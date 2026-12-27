import type { AuditLogger } from '../auth/audit.ts';
import {
  canReadFarm,
  canRespondToReviewRequest,
} from '../auth/authorization.ts';
import { generateId, isValidUuid } from '../auth/crypto.ts';
import { AppError } from '../auth/errors.ts';
import type { ResourceScopeStore } from '../auth/store.ts';
import type {
  AuthenticatedActor,
  FarmResourceRecord,
  RequestMetadata,
} from '../auth/types.ts';
import type {
  AffectedAreaType,
  BoundarySource,
  ExpertReviewWorkflowStatus,
  LocationQuality,
  ObservationSource,
  PlantingDatePrecision,
  PotatoGrowthStage,
  SymptomCategory,
  SymptomSeverity,
  SymptomStatus,
} from '../domain/enums.ts';
import type { DomainStore } from '../domain/repository.ts';
import type { GeospatialDomainService } from '../domain/service.ts';
import {
  decodeSyncCursor,
  encodeSyncCursor,
  hashCanonicalPayload,
} from './cursor.ts';
import type { SyncStore } from './repository.ts';
import {
  ALLOWED_ENTITY_OPERATIONS,
  MEDIA_ONLY_OPERATIONS,
  PUSH_ENTITY_TYPES,
  SYNC_SCHEMA_VERSION,
  type PushEntityType,
  type PushOperation,
  type ServerPullResponseDto,
  type SyncBatchItemResult,
  type SyncConflictRecord,
  type SyncPullCheckpointRecord,
  type SyncPushEnvelope,
  type SyncPushResponseDto,
  type SyncTombstoneRecord,
} from './types.ts';

function epochToIsoOrNull(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number' && Number.isFinite(val)) {
    return new Date(val).toISOString();
  }
  if (typeof val === 'string' && val.trim()) {
    const ms = Date.parse(val);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return null;
}

function asStrOrNull(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const t = val.trim();
  return t ? t : null;
}

function asNumOrNull(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function toScopeRecord(farm: {
  farmId: string;
  shortCode: string;
  farmNameOrCode: string;
  state: string;
  locality: string;
  areaName: string;
  ownerUserId: string;
  assignedExpertUserIds: string[];
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  createdByUserId: string;
  updatedByUserId: string;
}): FarmResourceRecord {
  return {
    farmId: farm.farmId,
    shortCode: farm.shortCode,
    farmNameOrCode: farm.farmNameOrCode,
    state: farm.state,
    locality: farm.locality,
    areaName: farm.areaName,
    ownerUserId: farm.ownerUserId,
    assignedExpertUserIds: [...farm.assignedExpertUserIds],
    notes: farm.notes,
    createdAt: farm.createdAt,
    updatedAt: farm.updatedAt,
    createdByUserId: farm.createdByUserId,
    updatedByUserId: farm.updatedByUserId,
  };
}

export class SyncService {
  private readonly syncStore: SyncStore;
  private readonly domainStore: DomainStore;
  private readonly domainService: GeospatialDomainService;
  private readonly resourceStore: ResourceScopeStore;
  private readonly audit: AuditLogger;
  private readonly now: () => number;

  constructor(deps: {
    syncStore: SyncStore;
    domainStore: DomainStore;
    domainService: GeospatialDomainService;
    resourceStore: ResourceScopeStore;
    audit: AuditLogger;
    now?: () => number;
  }) {
    this.syncStore = deps.syncStore;
    this.domainStore = deps.domainStore;
    this.domainService = deps.domainService;
    this.resourceStore = deps.resourceStore;
    this.audit = deps.audit;
    this.now = deps.now ?? (() => Date.now());
  }

  private async getAuthorizedFarmScope(
    actor: AuthenticatedActor,
    farmId: string,
  ): Promise<FarmResourceRecord | null> {
    const dFarm = await this.domainStore.getFarmById(farmId);
    const sFarm = this.resourceStore.getFarmById(farmId);
    if (!dFarm && !sFarm) return null;
    const scope = dFarm ? toScopeRecord(dFarm) : sFarm!;
    if (dFarm && sFarm) {
      scope.assignedExpertUserIds = [
        ...new Set([
          ...dFarm.assignedExpertUserIds,
          ...sFarm.assignedExpertUserIds,
        ]),
      ];
    }
    if (!canReadFarm(actor, scope)) {
      throw new AppError(
        403,
        'RESOURCE_OUT_OF_SCOPE',
        'You are not authorized to access this farm.',
      );
    }
    return scope;
  }

  private async bumpEntityVersion(
    entityType: string,
    entityId: string,
    farmId: string,
    actorUserId: string,
  ): Promise<number> {
    const existing = await this.syncStore.getEntityVersion(entityType, entityId);
    const nextVersion = existing ? existing.version + 1 : 1;
    await this.syncStore.upsertEntityVersion({
      entityType,
      entityId,
      farmId,
      version: nextVersion,
      lastModifiedAt: new Date(this.now()).toISOString(),
      lastModifiedBy: actorUserId,
    });
    return nextVersion;
  }

  private async logConflict(params: {
    operationId: string;
    queueId: string;
    actor: AuthenticatedActor;
    entityType: string;
    entityId: string;
    conflictType: string;
    reason: string;
    payloadSha256: string;
    serverVersion: number | null;
  }): Promise<SyncConflictRecord> {
    return this.syncStore.recordConflict({
      conflictId: generateId(),
      operationId: params.operationId,
      queueId: params.queueId,
      actorUserId: params.actor.userId,
      entityType: params.entityType,
      entityId: params.entityId,
      conflictType: params.conflictType,
      reason: params.reason,
      clientPayloadSha256: params.payloadSha256,
      serverVersion: params.serverVersion,
      resolutionStatus: 'OPEN',
      createdAt: new Date(this.now()).toISOString(),
    });
  }

  // ---------------------------------------------------------------------------
  // 1. Push Synchronization (Single Android Envelope)
  // ---------------------------------------------------------------------------
  public async pushOperation(
    actor: AuthenticatedActor,
    envelope: SyncPushEnvelope,
    idempotencyKeyHeader: string | null,
    meta: RequestMetadata,
  ): Promise<SyncPushResponseDto> {
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Push body must be a JSON object.');
    }

    const queueId = asStrOrNull(envelope.queueId);
    if (!queueId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'queueId is required.');
    }
    const operationId = asStrOrNull(envelope.operationId) ?? queueId;
    const idempotencyKey = idempotencyKeyHeader?.trim() || operationId;

    const entityTypeRaw = asStrOrNull(envelope.entityType)?.toUpperCase() ?? '';
    const operationRaw = asStrOrNull(envelope.operation)?.toUpperCase() ?? '';
    const entityId = asStrOrNull(envelope.entityId);

    if ((MEDIA_ONLY_OPERATIONS as readonly string[]).includes(operationRaw)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Operation '${operationRaw}' must use POST /api/v1/field/media/upload or /api/v1/media/uploads.`,
      );
    }

    if (!(PUSH_ENTITY_TYPES as readonly string[]).includes(entityTypeRaw)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Unsupported entityType '${entityTypeRaw}'.`,
      );
    }
    const entityType = entityTypeRaw as PushEntityType;

    if (
      !ALLOWED_ENTITY_OPERATIONS[entityType].includes(
        operationRaw as PushOperation,
      )
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Operation '${operationRaw}' is not valid for entityType '${entityType}'.`,
      );
    }
    const operation = operationRaw as PushOperation;

    if (!entityId || !isValidUuid(entityId)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'entityId must be a valid UUID.');
    }

    // Android wire format: payloadJson is a JSON-encoded STRING (double-serialized)
    if (typeof envelope.payloadJson !== 'string' || !envelope.payloadJson.trim()) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'payloadJson must be a non-empty JSON-encoded string.',
      );
    }

    let payload: Record<string, unknown>;
    try {
      const decoded = JSON.parse(envelope.payloadJson);
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
        throw new Error('not object');
      }
      payload = decoded as Record<string, unknown>;
    } catch {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'payloadJson does not contain a valid JSON object.',
      );
    }

    // Compute canonical SHA-256 hash independent of key ordering
    const payloadSha256 = hashCanonicalPayload(payload);
    const clientSentAt = epochToIsoOrNull(envelope.sentAtEpochMs);
    const schemaVersion =
      typeof envelope.schemaVersion === 'number' &&
      Number.isInteger(envelope.schemaVersion)
        ? envelope.schemaVersion
        : SYNC_SCHEMA_VERSION;

    // -------------------------------------------------------------------------
    // Idempotency Check: Safe replay OR reject reused key with changed payload
    // -------------------------------------------------------------------------
    const existingOp = await this.syncStore.getOperationByActorAndIdemKey(
      actor.userId,
      idempotencyKey,
    );
    if (existingOp) {
      if (existingOp.payloadSha256 !== payloadSha256) {
        await this.logConflict({
          operationId,
          queueId,
          actor,
          entityType,
          entityId,
          conflictType: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
          reason:
            'Idempotency key was previously accepted with a different canonical payload hash.',
          payloadSha256,
          serverVersion: existingOp.entityVersion,
        });
        await this.syncStore.recordOperation({
          operationId,
          queueId,
          idempotencyKey,
          actorUserId: actor.userId,
          installationId: asStrOrNull(envelope.installationId) ?? actor.installationId,
          entityType,
          operationName: operation,
          entityId,
          payloadSha256,
          schemaVersion,
          clientSentAt,
          status: 'CONFLICT',
          httpStatus: 409,
          remoteRef: null,
          entityVersion: existingOp.entityVersion,
          errorCode: 'CONFLICT',
          errorMessage: 'Idempotency key reused with a changed payload.',
          serverReceivedAt: new Date(this.now()).toISOString(),
        });
        this.audit.record({
          action: 'SYNC_PUSH_CONFLICT',
          actorUserId: actor.userId,
          actorRole: actor.role,
          targetType: entityType,
          targetId: entityId,
          installationId: actor.installationId,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          requestId: meta.requestId,
          outcome: 'DENIED',
          reasonCode: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
        });
        throw new AppError(
          409,
          'CONFLICT',
          'Idempotency key was already used with a different payload.',
        );
      }

      // Safe replay of identical request
      return {
        accepted: true,
        remoteRef: existingOp.remoteRef ?? `${entityType.toLowerCase()}://${entityId}`,
        message: 'Replayed previously accepted operation.',
        operationId: existingOp.operationId,
        queueId: existingOp.queueId,
        replayed: true,
        version: existingOp.entityVersion,
        serverTimeEpochMs: this.now(),
      };
    }

    // -------------------------------------------------------------------------
    // Execute domain operation with strict parent-child & conflict rules
    // -------------------------------------------------------------------------
    try {
      const outcome = await this.dispatchOperation({
        actor,
        entityType,
        operation,
        entityId,
        payload,
        operationId,
        queueId,
        payloadSha256,
        expectedVersion:
          typeof envelope.expectedVersion === 'number' &&
          Number.isInteger(envelope.expectedVersion)
            ? envelope.expectedVersion
            : undefined,
        installationId: asStrOrNull(envelope.installationId) ?? actor.installationId,
        meta,
      });

      await this.syncStore.recordOperation({
        operationId,
        queueId,
        idempotencyKey,
        actorUserId: actor.userId,
        installationId: asStrOrNull(envelope.installationId) ?? actor.installationId,
        entityType,
        operationName: operation,
        entityId,
        payloadSha256,
        schemaVersion,
        clientSentAt,
        status: 'ACCEPTED',
        httpStatus: 200,
        remoteRef: outcome.remoteRef,
        entityVersion: outcome.version,
        errorCode: null,
        errorMessage: null,
        serverReceivedAt: new Date(this.now()).toISOString(),
      });

      this.audit.record({
        action: 'SYNC_PUSH_ACCEPTED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: entityType,
        targetId: entityId,
        installationId: actor.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'ALLOWED',
        details: { operation, operationId, version: outcome.version },
      });

      return {
        accepted: true,
        remoteRef: outcome.remoteRef,
        message: outcome.message,
        operationId,
        queueId,
        replayed: false,
        version: outcome.version,
        serverTimeEpochMs: this.now(),
        ...(outcome.duplicateCandidates?.length
          ? { duplicateCandidates: outcome.duplicateCandidates }
          : {}),
      };
    } catch (err) {
      const appErr = err instanceof AppError ? err : null;
      const isConflict = appErr?.statusCode === 409;
      await this.syncStore.recordOperation({
        operationId,
        queueId,
        idempotencyKey,
        actorUserId: actor.userId,
        installationId: asStrOrNull(envelope.installationId) ?? actor.installationId,
        entityType,
        operationName: operation,
        entityId,
        payloadSha256,
        schemaVersion,
        clientSentAt,
        status: isConflict ? 'CONFLICT' : 'REJECTED',
        httpStatus: appErr?.statusCode ?? 500,
        remoteRef: null,
        entityVersion: null,
        errorCode: appErr?.code ?? 'INTERNAL_ERROR',
        errorMessage: appErr?.message ?? 'Synchronization operation failed.',
        serverReceivedAt: new Date(this.now()).toISOString(),
      });
      this.audit.record({
        action: isConflict ? 'SYNC_PUSH_CONFLICT' : 'SYNC_PUSH_REJECTED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: entityType,
        targetId: entityId,
        installationId: actor.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: isConflict ? 'DENIED' : 'FAILED',
        reasonCode: appErr?.code ?? 'INTERNAL_ERROR',
        details: { operation, operationId },
      });
      throw err;
    }
  }

  /**
   * Batch push endpoint returning explicit per-operation status.
   * Never silently marks a rejected item as accepted.
   */
  public async pushBatch(
    actor: AuthenticatedActor,
    envelopes: SyncPushEnvelope[],
    meta: RequestMetadata,
  ): Promise<{
    allAccepted: boolean;
    serverTimeEpochMs: number;
    results: SyncBatchItemResult[];
  }> {
    if (!Array.isArray(envelopes) || envelopes.length === 0) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'operations must be a non-empty array of SyncPushEnvelope objects.',
      );
    }
    if (envelopes.length > 50) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Batch push supports at most 50 operations per request.',
      );
    }

    const results: SyncBatchItemResult[] = [];
    for (const env of envelopes) {
      const queueId = asStrOrNull(env?.queueId) ?? 'UNKNOWN';
      const operationId = asStrOrNull(env?.operationId) ?? queueId;
      try {
        const res = await this.pushOperation(actor, env, null, meta);
        results.push({
          queueId: res.queueId,
          operationId: res.operationId,
          entityType: String(env.entityType ?? ''),
          entityId: String(env.entityId ?? ''),
          operation: String(env.operation ?? ''),
          status: res.replayed ? 'REPLAYED' : 'ACCEPTED',
          httpStatus: 200,
          accepted: true,
          remoteRef: res.remoteRef,
          version: res.version,
          message: res.message,
        });
      } catch (err) {
        const appErr = err instanceof AppError ? err : null;
        results.push({
          queueId,
          operationId,
          entityType: String(env?.entityType ?? ''),
          entityId: String(env?.entityId ?? ''),
          operation: String(env?.operation ?? ''),
          status: appErr?.statusCode === 409 ? 'CONFLICT' : 'REJECTED',
          httpStatus: appErr?.statusCode ?? 500,
          accepted: false,
          message: appErr?.message ?? 'Operation rejected.',
          errorCode: appErr?.code ?? 'INTERNAL_ERROR',
        });
      }
    }

    return {
      allAccepted: results.every((r) => r.accepted),
      serverTimeEpochMs: this.now(),
      results,
    };
  }

  private async dispatchOperation(params: {
    actor: AuthenticatedActor;
    entityType: PushEntityType;
    operation: PushOperation;
    entityId: string;
    payload: Record<string, unknown>;
    operationId: string;
    queueId: string;
    payloadSha256: string;
    expectedVersion?: number;
    installationId: string | null;
    meta: RequestMetadata;
  }): Promise<{
    remoteRef: string;
    version: number;
    message: string;
    duplicateCandidates?: SyncPushResponseDto['duplicateCandidates'];
  }> {
    const {
      actor,
      operation,
      entityId,
      payload,
      operationId,
      queueId,
      payloadSha256,
      expectedVersion,
      installationId,
      meta,
    } = params;

    switch (operation) {
      case 'CREATE_FARM': {
        const created = await this.domainService.createFarm(
          actor,
          {
            farmId: entityId,
            farmNameOrCode: String(payload.farmNameOrCode ?? ''),
            farmerReference: asStrOrNull(payload.farmerNameOrIdentifier),
            state: String(payload.state ?? ''),
            locality: String(payload.locality ?? ''),
            areaName: asStrOrNull(payload.areaName) ?? '',
            latitude: asNumOrNull(payload.latitude),
            longitude: asNumOrNull(payload.longitude),
            gpsAccuracyMeters: asNumOrNull(payload.gpsAccuracyMeters),
            locationQuality: asStrOrNull(payload.locationQuality) as LocationQuality | null,
            locationCapturedAt: epochToIsoOrNull(payload.locationCapturedAtEpochMs),
            cropType: asStrOrNull(payload.cropType),
            potatoVariety: asStrOrNull(payload.potatoVariety),
            plantingDate: epochToIsoOrNull(payload.plantingDateEpochMs),
            plantingDatePrecision: asStrOrNull(
              payload.plantingDatePrecision,
            ) as PlantingDatePrecision | null,
            plantingDateSource: asStrOrNull(payload.plantingDateSource),
            farmAreaHectares: asNumOrNull(payload.farmAreaHectares),
            notes: asStrOrNull(payload.notes),
            registeredAt: epochToIsoOrNull(payload.registeredAtEpochMs),
            registeredByName: asStrOrNull(payload.registeredByName),
            installationId,
          },
          meta,
        );
        const version = await this.bumpEntityVersion(
          'FARM',
          created.farm.farmId,
          created.farm.farmId,
          actor.userId,
        );

        // Non-merging duplicate-farm detection advisory
        let duplicateCandidates: SyncPushResponseDto['duplicateCandidates'];
        if (
          created.farm.latitude !== null ||
          created.farm.farmNameOrCode.trim().length > 0
        ) {
          const dups = await this.domainService.findDuplicateCandidates(
            actor,
            {
              excludeFarmId: created.farm.farmId,
              farmNameOrCode: created.farm.farmNameOrCode,
              state: created.farm.state,
              locality: created.farm.locality,
              latitude: created.farm.latitude,
              longitude: created.farm.longitude,
              radiusMeters: 300,
              limit: 5,
            },
            meta,
          );
          if (dups.candidates.length > 0) {
            duplicateCandidates = dups.candidates.map((c) => ({
              farmId: c.farmId,
              shortCode: c.shortCode,
              farmNameOrCode: c.farmNameOrCode,
              distanceMeters: c.distanceMeters,
              matchScore: c.matchScore,
              autoMerged: false,
            }));
          }
        }

        return {
          remoteRef: `farm://${created.farm.farmId}`,
          version,
          message: 'Farm created.',
          duplicateCandidates,
        };
      }

      case 'UPDATE_FARM': {
        const existingVersion = await this.syncStore.getEntityVersion(
          'FARM',
          entityId,
        );
        if (
          expectedVersion !== undefined &&
          existingVersion !== null &&
          expectedVersion !== existingVersion.version
        ) {
          await this.logConflict({
            operationId,
            queueId,
            actor,
            entityType: 'FARM',
            entityId,
            conflictType: 'CONCURRENT_FARM_UPDATE',
            reason: `Expected version ${expectedVersion} does not match current server version ${existingVersion.version}.`,
            payloadSha256,
            serverVersion: existingVersion.version,
          });
          throw new AppError(
            409,
            'CONFLICT',
            `Concurrent farm update conflict: expected version ${expectedVersion}, server version is ${existingVersion.version}.`,
          );
        }

        // Note: diagnosisSummaryStatus from client is ALWAYS ignored (server-authoritative)
        const updated = await this.domainService.updateFarm(
          actor,
          entityId,
          {
            farmNameOrCode: asStrOrNull(payload.farmNameOrCode) ?? undefined,
            farmerReference:
              'farmerNameOrIdentifier' in payload
                ? asStrOrNull(payload.farmerNameOrIdentifier)
                : undefined,
            areaName:
              'areaName' in payload
                ? asStrOrNull(payload.areaName) ?? ''
                : undefined,
            latitude: 'latitude' in payload ? asNumOrNull(payload.latitude) : undefined,
            longitude: 'longitude' in payload ? asNumOrNull(payload.longitude) : undefined,
            gpsAccuracyMeters:
              'gpsAccuracyMeters' in payload
                ? asNumOrNull(payload.gpsAccuracyMeters)
                : undefined,
            locationQuality:
              'locationQuality' in payload
                ? (asStrOrNull(payload.locationQuality) as LocationQuality | null)
                : undefined,
            locationCapturedAt:
              'locationCapturedAtEpochMs' in payload
                ? epochToIsoOrNull(payload.locationCapturedAtEpochMs)
                : undefined,
            cropType:
              'cropType' in payload ? asStrOrNull(payload.cropType) : undefined,
            potatoVariety:
              'potatoVariety' in payload
                ? asStrOrNull(payload.potatoVariety)
                : undefined,
            plantingDate:
              'plantingDateEpochMs' in payload
                ? epochToIsoOrNull(payload.plantingDateEpochMs)
                : undefined,
            plantingDatePrecision:
              'plantingDatePrecision' in payload
                ? (asStrOrNull(
                    payload.plantingDatePrecision,
                  ) as PlantingDatePrecision | null)
                : undefined,
            plantingDateSource:
              'plantingDateSource' in payload
                ? asStrOrNull(payload.plantingDateSource)
                : undefined,
            farmAreaHectares:
              'farmAreaHectares' in payload
                ? asNumOrNull(payload.farmAreaHectares)
                : undefined,
            notes: 'notes' in payload ? asStrOrNull(payload.notes) : undefined,
          },
          meta,
        );
        const version = await this.bumpEntityVersion(
          'FARM',
          updated.farm.farmId,
          updated.farm.farmId,
          actor.userId,
        );
        return {
          remoteRef: `farm://${updated.farm.farmId}`,
          version,
          message: 'Farm updated.',
        };
      }

      case 'CREATE_FARM_BOUNDARY': {
        const farmId = String(payload.farmId ?? '');
        const created = await this.domainService.createBoundary(
          actor,
          farmId,
          {
            boundaryId: entityId,
            label: asStrOrNull(payload.label),
            // Triple-serialized GeoJSON string inside payloadJson
            geometry: payload.geometryGeoJson,
            boundarySource: String(payload.source ?? 'GPS_WALK') as BoundarySource,
            boundaryQuality: String(
              payload.quality ?? 'APPROXIMATE_ONLY',
            ) as LocationQuality,
            capturedAt:
              epochToIsoOrNull(payload.createdAtEpochMs) ??
              new Date(this.now()).toISOString(),
            notes: asStrOrNull(payload.notes),
            clientAreaHectares: asNumOrNull(payload.computedAreaHectares),
            clientCentroidLat: asNumOrNull(payload.centroidLat),
            clientCentroidLon: asNumOrNull(payload.centroidLon),
            installationId,
          },
          meta,
        );
        const version = await this.bumpEntityVersion(
          'FARM_BOUNDARY',
          created.boundaryId,
          created.farmId,
          actor.userId,
        );
        return {
          remoteRef: `boundary://${created.boundaryId}`,
          version,
          message: `Boundary version ${created.versionNumber} saved.`,
        };
      }

      case 'CREATE_VISIT': {
        const farmId = String(payload.farmId ?? '');
        const created = await this.domainService.createVisit(
          actor,
          farmId,
          {
            visitId: entityId,
            visitedAt:
              epochToIsoOrNull(payload.visitedAtEpochMs) ??
              new Date(this.now()).toISOString(),
            latitude: asNumOrNull(payload.latitude),
            longitude: asNumOrNull(payload.longitude),
            gpsAccuracyMeters: asNumOrNull(payload.gpsAccuracyMeters),
            locationQuality: asStrOrNull(
              payload.locationQuality,
            ) as LocationQuality | null,
            locationCapturedAt: epochToIsoOrNull(payload.locationCapturedAtEpochMs),
            growthStage: String(payload.growthStage ?? 'UNKNOWN') as PotatoGrowthStage,
            symptomStatus: String(
              payload.symptomStatus ?? 'UNCERTAIN',
            ) as SymptomStatus,
            symptomSeverity: asStrOrNull(
              payload.symptomSeverity,
            ) as SymptomSeverity | null,
            firstSymptomObservedAt: epochToIsoOrNull(
              payload.firstSymptomObservedAtEpochMs,
            ),
            observationSource: (asStrOrNull(payload.observationSource) ??
              'DIRECT_FIELD_INSPECTION') as ObservationSource,
            fieldNotes: asStrOrNull(payload.notes),
            reviewStatus: (asStrOrNull(payload.expertReviewStatus) ??
              'PENDING_EXPERT_REVIEW') as ExpertReviewWorkflowStatus,
            syncStatus: 'UPLOADED',
            clientCreatedAt: epochToIsoOrNull(payload.createdAtEpochMs),
            installationId,
          },
          meta,
        );
        const version = await this.bumpEntityVersion(
          'VISIT',
          created.visit.visitId,
          created.visit.farmId,
          actor.userId,
        );
        return {
          remoteRef: `visit://${created.visit.visitId}`,
          version,
          message: 'Immutable visit recorded.',
        };
      }

      case 'UPDATE_VISIT': {
        const existingVisit = await this.domainStore.getVisitById(entityId);
        if (!existingVisit) {
          throw new AppError(404, 'NOT_FOUND', 'Parent visit not found.');
        }
        await this.getAuthorizedFarmScope(actor, existingVisit.farmId);

        // NO blind last-write-wins: historical scientific observations are immutable!
        const mutatesScientificFields =
          ('symptomStatus' in payload &&
            payload.symptomStatus !== existingVisit.symptomStatus) ||
          ('growthStage' in payload &&
            payload.growthStage !== existingVisit.growthStage) ||
          ('symptomSeverity' in payload &&
            (asStrOrNull(payload.symptomSeverity) ?? null) !==
              existingVisit.symptomSeverity) ||
          ('visitedAtEpochMs' in payload &&
            epochToIsoOrNull(payload.visitedAtEpochMs) !==
              existingVisit.visitedAt);

        if (mutatesScientificFields) {
          await this.logConflict({
            operationId,
            queueId,
            actor,
            entityType: 'VISIT',
            entityId,
            conflictType: 'IMMUTABLE_VISIT_CONFLICT',
            reason:
              'Attempted to overwrite scientific observations on an immutable historical visit.',
            payloadSha256,
            serverVersion: 1,
          });
          throw new AppError(
            409,
            'CONFLICT',
            'Historical visits are immutable and scientific fields cannot be overwritten. Create a new visit instead.',
          );
        }

        // Only safe append-only workflow status event (e.g., PENDING_SYNC)
        const requestedStatus = asStrOrNull(
          payload.expertReviewStatus,
        ) as ExpertReviewWorkflowStatus | null;
        if (requestedStatus === 'PENDING_SYNC') {
          await this.domainStore.appendVisitReviewStatusEvent({
            eventId: generateId(),
            visitId: existingVisit.visitId,
            farmId: existingVisit.farmId,
            previousStatus: existingVisit.reviewStatus,
            newStatus: 'PENDING_SYNC',
            reason: 'Field review update synchronized',
            changedByUserId: actor.userId,
            changedAt: new Date(this.now()).toISOString(),
          });
          const version = await this.bumpEntityVersion(
            'VISIT',
            existingVisit.visitId,
            existingVisit.farmId,
            actor.userId,
          );
          return {
            remoteRef: `visit://${existingVisit.visitId}`,
            version,
            message: 'Appended visit review workflow event without mutating historical visit.',
          };
        }

        throw new AppError(
          409,
          'CONFLICT',
          'Historical visits cannot be overwritten via UPDATE_VISIT.',
        );
      }

      case 'CREATE_VISIT_SYMPTOM': {
        const visitId = String(payload.visitId ?? '');
        const created = await this.domainService.createSymptom(
          actor,
          visitId,
          {
            symptomId: entityId,
            category: String(payload.category ?? 'OTHER') as SymptomCategory,
            affectedPart: asStrOrNull(payload.affectedPart),
            description: String(payload.description ?? ''),
            severity: asStrOrNull(payload.severity) as SymptomSeverity | null,
            notes: asStrOrNull(payload.notes),
            installationId,
          },
          meta,
        );
        const version = await this.bumpEntityVersion(
          'VISIT_SYMPTOM',
          created.symptomId,
          created.farmId,
          actor.userId,
        );
        return {
          remoteRef: `symptom://${created.symptomId}`,
          version,
          message: 'Symptom observation recorded.',
        };
      }

      case 'CREATE_AFFECTED_AREA': {
        const visitId = String(payload.visitId ?? '');
        const created = await this.domainService.createAffectedArea(
          actor,
          visitId,
          {
            areaId: entityId,
            areaType: String(payload.areaType ?? 'OTHER') as AffectedAreaType,
            geometry: payload.geometryGeoJson,
            geometryQuality: String(
              payload.drawingQuality ?? 'APPROXIMATE_ONLY',
            ) as LocationQuality,
            capturedAt:
              epochToIsoOrNull(payload.recordedAtEpochMs) ??
              new Date(this.now()).toISOString(),
            description: asStrOrNull(payload.description),
            notes: asStrOrNull(payload.notes),
            clientAreaHectares: asNumOrNull(payload.computedAreaHectares),
            installationId,
          },
          meta,
        );
        const version = await this.bumpEntityVersion(
          'AFFECTED_AREA',
          created.areaId,
          created.farmId,
          actor.userId,
        );
        return {
          remoteRef: `affected-area://${created.areaId}`,
          version,
          message: 'Affected area recorded.',
        };
      }

      case 'SUBMIT_REVIEW_REQUEST_RESPONSE': {
        const request = this.resourceStore.getReviewRequestById(entityId);
        if (!request) {
          throw new AppError(404, 'NOT_FOUND', 'Review request not found.');
        }
        const farmScope = await this.getAuthorizedFarmScope(actor, request.farmId);
        if (!farmScope || !canRespondToReviewRequest(actor, farmScope)) {
          throw new AppError(
            403,
            'RESOURCE_OUT_OF_SCOPE',
            'You are not authorized to respond to this review request.',
          );
        }
        if (request.status === 'CLOSED') {
          await this.logConflict({
            operationId,
            queueId,
            actor,
            entityType: 'REVIEW_REQUEST_RESPONSE',
            entityId,
            conflictType: 'REVIEW_REQUEST_CLOSED',
            reason: 'Cannot submit response to a closed expert review request.',
            payloadSha256,
            serverVersion: null,
          });
          throw new AppError(
            409,
            'CONFLICT',
            'Cannot respond to a closed expert review request.',
          );
        }
        const responseText = asStrOrNull(payload.repResponseText);
        if (!responseText) {
          throw new AppError(400, 'VALIDATION_ERROR', 'repResponseText is required.');
        }
        const nowIso = new Date(this.now()).toISOString();
        // Preserve response history (never silently drop previous response)
        await this.syncStore.appendReviewRequestResponse({
          responseId: generateId(),
          requestId: request.requestId,
          farmId: request.farmId,
          visitId: request.visitId,
          respondedByUserId: actor.userId,
          responseText,
          clientRespondedAt: epochToIsoOrNull(payload.respondedAtEpochMs),
          serverReceivedAt: nowIso,
          operationId,
        });
        const updatedReq = this.resourceStore.updateReviewRequest({
          ...request,
          status: 'SENT_TO_EXPERT',
          repResponseText: responseText,
          respondedByUserId: actor.userId,
          respondedAt: nowIso,
          updatedAt: nowIso,
        });
        const version = await this.bumpEntityVersion(
          'REVIEW_REQUEST',
          updatedReq.requestId,
          updatedReq.farmId,
          actor.userId,
        );
        await this.syncStore.appendChangeFeed({
          entityType: 'REVIEW_REQUEST',
          entityId: updatedReq.requestId,
          farmId: updatedReq.farmId,
          visitId: updatedReq.visitId,
          operation: 'UPSERT',
          version,
          payload: {
            requestId: updatedReq.requestId,
            requestNumber: updatedReq.requestNumber,
            farmId: updatedReq.farmId,
            visitId: updatedReq.visitId,
            status: updatedReq.status,
            requestedDetails: updatedReq.requestedDetails,
            repResponseText: updatedReq.repResponseText,
            respondedAtEpochMs: updatedReq.respondedAt
              ? Date.parse(updatedReq.respondedAt)
              : null,
            respondedBy: updatedReq.respondedByUserId,
            updatedAtEpochMs: Date.parse(updatedReq.updatedAt),
          },
          changedAt: nowIso,
        });
        return {
          remoteRef: `review-request://${updatedReq.requestId}`,
          version,
          message: 'Review request response recorded in history.',
        };
      }

      case 'CREATE_TREATMENT': {
        const farmId = asStrOrNull(payload.farmId);
        if (!farmId || !isValidUuid(farmId)) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Valid farmId is required.');
        }
        await this.getAuthorizedFarmScope(actor, farmId);
        const nowIso = new Date(this.now()).toISOString();
        const saved = await this.syncStore.createTreatment({
          treatmentId: entityId,
          farmId,
          visitId: asStrOrNull(payload.visitId),
          diagnosisId: asStrOrNull(payload.diagnosisId),
          treatmentType: asStrOrNull(payload.treatmentType) ?? 'OTHER',
          status: asStrOrNull(payload.status) ?? 'PLANNED',
          source: asStrOrNull(payload.source) ?? 'FIELD_DECISION',
          productName: asStrOrNull(payload.productName),
          activeIngredient: asStrOrNull(payload.activeIngredient),
          dosage: asNumOrNull(payload.dosage),
          dosageUnit: asStrOrNull(payload.dosageUnit),
          applicationMethod: asStrOrNull(payload.applicationMethod),
          waterVolumeLiters: asNumOrNull(payload.waterVolumeLiters),
          targetAreaDescription: asStrOrNull(payload.targetAreaDescription),
          appliedByName: asStrOrNull(payload.appliedByName),
          costSdg: asNumOrNull(payload.costSdg),
          weatherCondition: asStrOrNull(payload.weatherCondition),
          plannedAt: epochToIsoOrNull(payload.plannedAtEpochMs),
          appliedAt: epochToIsoOrNull(payload.appliedAtEpochMs),
          notes: asStrOrNull(payload.notes),
          version: 1,
          installationId,
          createdByUserId: actor.userId,
          updatedByUserId: actor.userId,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        const version = await this.bumpEntityVersion(
          'TREATMENT',
          saved.treatmentId,
          saved.farmId,
          actor.userId,
        );
        return {
          remoteRef: `treatment://${saved.treatmentId}`,
          version,
          message: 'Treatment recorded.',
        };
      }

      case 'UPDATE_TREATMENT': {
        const existing = await this.syncStore.getTreatmentById(entityId);
        if (!existing) {
          throw new AppError(404, 'NOT_FOUND', 'Treatment not found.');
        }
        await this.getAuthorizedFarmScope(actor, existing.farmId);
        if (expectedVersion !== undefined && expectedVersion !== existing.version) {
          await this.logConflict({
            operationId,
            queueId,
            actor,
            entityType: 'TREATMENT',
            entityId,
            conflictType: 'CONCURRENT_TREATMENT_UPDATE',
            reason: `Expected version ${expectedVersion}, server version is ${existing.version}.`,
            payloadSha256,
            serverVersion: existing.version,
          });
          throw new AppError(
            409,
            'CONFLICT',
            `Concurrent treatment update conflict: expected version ${expectedVersion}, server version is ${existing.version}.`,
          );
        }
        const saved = await this.syncStore.updateTreatment({
          ...existing,
          status: asStrOrNull(payload.status) ?? existing.status,
          appliedAt:
            'appliedAtEpochMs' in payload
              ? epochToIsoOrNull(payload.appliedAtEpochMs)
              : existing.appliedAt,
          notes: 'notes' in payload ? asStrOrNull(payload.notes) : existing.notes,
          version: existing.version + 1,
          updatedByUserId: actor.userId,
          updatedAt: new Date(this.now()).toISOString(),
        });
        const version = await this.bumpEntityVersion(
          'TREATMENT',
          saved.treatmentId,
          saved.farmId,
          actor.userId,
        );
        return {
          remoteRef: `treatment://${saved.treatmentId}`,
          version,
          message: 'Treatment updated.',
        };
      }

      case 'CREATE_TREATMENT_FOLLOWUP': {
        const treatmentId = asStrOrNull(payload.treatmentId);
        if (!treatmentId || !isValidUuid(treatmentId)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Valid treatmentId is required.',
          );
        }
        const treatment = await this.syncStore.getTreatmentById(treatmentId);
        if (!treatment) {
          throw new AppError(404, 'NOT_FOUND', 'Parent treatment not found.');
        }
        await this.getAuthorizedFarmScope(actor, treatment.farmId);
        const nowIso = new Date(this.now()).toISOString();
        const saved = await this.syncStore.createTreatmentFollowUp({
          followUpId: entityId,
          farmId: treatment.farmId,
          treatmentId: treatment.treatmentId,
          followedUpAt: epochToIsoOrNull(payload.followedUpAtEpochMs) ?? nowIso,
          outcome: asStrOrNull(payload.outcome) ?? 'NO_CHANGE',
          symptomStatusAfter: asStrOrNull(payload.symptomStatusAfter),
          symptomSeverityAfter: asStrOrNull(payload.symptomSeverityAfter),
          observations: asStrOrNull(payload.observations),
          sideEffectsObserved: asStrOrNull(payload.sideEffectsObserved),
          nextFollowUpDueAt: epochToIsoOrNull(payload.nextFollowUpDueAtEpochMs),
          recordedByName: asStrOrNull(payload.recordedByName) ?? actor.fullName,
          installationId,
          createdByUserId: actor.userId,
          createdAt: nowIso,
        });
        const version = await this.bumpEntityVersion(
          'TREATMENT_FOLLOWUP',
          saved.followUpId,
          saved.farmId,
          actor.userId,
        );
        return {
          remoteRef: `followup://${saved.followUpId}`,
          version,
          message: 'Treatment follow-up recorded.',
        };
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Pull Synchronization (Opaque Cursor + Legacy `since` + Tombstones)
  // ---------------------------------------------------------------------------
  public async pullUpdates(
    actor: AuthenticatedActor,
    params: {
      installationId: string | null;
      cursor?: string;
      sinceEpochMs?: number;
      limit?: number;
    },
    meta: RequestMetadata,
  ): Promise<ServerPullResponseDto> {
    const limit = Math.min(200, Math.max(1, params.limit ?? 50));
    let afterSeq = 0;
    let sinceIso: string | undefined;

    if (params.cursor) {
      const decoded = decodeSyncCursor(params.cursor, actor.userId);
      afterSeq = decoded.seq;
    } else if (
      params.sinceEpochMs !== undefined &&
      Number.isFinite(params.sinceEpochMs) &&
      params.sinceEpochMs >= 0
    ) {
      sinceIso = new Date(params.sinceEpochMs).toISOString();
    }

    // Scope strictly derived from validated actor (never installationId!)
    const allFarms = await this.domainStore.listFarms();
    const authorizedFarmIds = new Set<string>();
    for (const f of allFarms) {
      const scope = toScopeRecord(f);
      const sFarm = this.resourceStore.getFarmById(f.farmId);
      if (sFarm) {
        scope.assignedExpertUserIds = [
          ...new Set([
            ...scope.assignedExpertUserIds,
            ...sFarm.assignedExpertUserIds,
          ]),
        ];
      }
      if (canReadFarm(actor, scope)) {
        authorizedFarmIds.add(f.farmId);
      }
    }
    for (const sf of this.resourceStore.listAllFarms()) {
      if (canReadFarm(actor, sf)) authorizedFarmIds.add(sf.farmId);
    }

    const { entries, hasMore } = await this.syncStore.listChangesSince({
      afterSeq,
      sinceIso,
      authorizedFarmIds,
      includeAllFarms: actor.role === 'ADMINISTRATOR',
      limit,
    });

    const diagnoses: Array<Record<string, unknown>> = [];
    const expertReviews: Array<Record<string, unknown>> = [];
    const reviewRequests: Array<Record<string, unknown>> = [];
    const tombstones: ServerPullResponseDto['tombstones'] = [];

    let lastSeq = afterSeq;
    for (const e of entries) {
      if (e.changeSeq > lastSeq) lastSeq = e.changeSeq;
      if (e.entityType === 'DIAGNOSIS') diagnoses.push(e.payload);
      else if (e.entityType === 'EXPERT_REVIEW') expertReviews.push(e.payload);
      else if (e.entityType === 'REVIEW_REQUEST') reviewRequests.push(e.payload);
      else if (e.entityType === 'TOMBSTONE') {
        tombstones.push({
          entityType: String(e.payload.entityType ?? 'UNKNOWN'),
          entityId: e.entityId,
          farmId: e.farmId,
          deletedAtEpochMs: Date.parse(e.changedAt),
          changeSeq: e.changeSeq,
          reason: asStrOrNull(e.payload.reason),
        });
      }
    }

    const cursor = encodeSyncCursor(lastSeq, actor.userId);
    const nextCursor = hasMore ? cursor : null;
    const nowMs = this.now();

    const effectiveInstallId = params.installationId ?? actor.installationId;
    if (effectiveInstallId) {
      await this.syncStore.upsertCheckpoint({
        actorUserId: actor.userId,
        installationId: effectiveInstallId,
        lastChangeSeq: lastSeq,
        lastCursor: cursor,
        lastPullAt: new Date(nowMs).toISOString(),
      });
    }

    this.audit.record({
      action: 'SYNC_PULL',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'SYNC_FEED',
      targetId: effectiveInstallId ?? 'NO_INSTALLATION_ID',
      installationId: effectiveInstallId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { returned: entries.length, hasMore, lastSeq },
    });

    return {
      schemaVersion: SYNC_SCHEMA_VERSION,
      serverTimeEpochMs: nowMs,
      version: lastSeq,
      cursor,
      nextCursor,
      hasMore,
      diagnoses,
      expertReviews,
      reviewRequests,
      tombstones,
    };
  }

  public async getPullCheckpoint(
    actor: AuthenticatedActor,
    installationId: string,
  ): Promise<SyncPullCheckpointRecord | null> {
    return this.syncStore.getCheckpoint(actor.userId, installationId);
  }

  public async publishDiagnosisToFeed(params: {
    diagnosisId: string;
    farmId: string;
    visitId: string;
    payload: Record<string, unknown>;
    actorUserId: string;
  }) {
    const version = await this.bumpEntityVersion(
      'DIAGNOSIS',
      params.diagnosisId,
      params.farmId,
      params.actorUserId,
    );
    return this.syncStore.appendChangeFeed({
      entityType: 'DIAGNOSIS',
      entityId: params.diagnosisId,
      farmId: params.farmId,
      visitId: params.visitId,
      operation: 'UPSERT',
      version,
      payload: params.payload,
      changedAt: new Date(this.now()).toISOString(),
    });
  }

  public async recordAuthorizedTombstone(params: {
    actor: AuthenticatedActor;
    entityType: string;
    entityId: string;
    farmId: string;
    reason?: string | null;
  }): Promise<SyncTombstoneRecord> {
    if (params.actor.role !== 'ADMINISTRATOR') {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only administrators may issue synchronization tombstones.',
      );
    }
    const nowIso = new Date(this.now()).toISOString();
    const feedEntry = await this.syncStore.appendChangeFeed({
      entityType: 'TOMBSTONE',
      entityId: params.entityId,
      farmId: params.farmId,
      visitId: null,
      operation: 'DELETE',
      version: 1,
      payload: {
        entityType: params.entityType,
        entityId: params.entityId,
        reason: params.reason ?? null,
      },
      changedAt: nowIso,
    });
    return this.syncStore.createTombstone({
      tombstoneId: generateId(),
      entityType: params.entityType,
      entityId: params.entityId,
      farmId: params.farmId,
      deletedByUserId: params.actor.userId,
      reason: params.reason ?? null,
      changeSeq: feedEntry.changeSeq,
      deletedAt: nowIso,
    });
  }
}
