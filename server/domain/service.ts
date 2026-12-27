import type { AuditLogger } from '../auth/audit.ts';
import {
  canCreateFarm,
  canReadFarm,
  canUpdateFarm,
  isExpertAssignedToFarm,
} from '../auth/authorization.ts';
import { generateId } from '../auth/crypto.ts';
import { AppError } from '../auth/errors.ts';
import type { AuthStore, ResourceScopeStore } from '../auth/store.ts';
import type {
  AuthenticatedActor,
  FarmResourceRecord,
  RequestMetadata,
} from '../auth/types.ts';
import {
  AFFECTED_AREA_TYPES,
  BOUNDARY_SOURCES,
  EXPERT_REVIEW_WORKFLOW_STATUSES,
  LOCATION_QUALITIES,
  OBSERVATION_SOURCES,
  PLANTING_DATE_PRECISIONS,
  POTATO_GROWTH_STAGES,
  SYMPTOM_CATEGORIES,
  SYMPTOM_SEVERITIES,
  SYMPTOM_STATUSES,
  SYNC_STATUSES,
  suggestLocationQualityFromAccuracy,
  type ExpertReviewWorkflowStatus,
} from './enums.ts';
import {
  enforceQualityIntegrity,
  isOutsideSudanPlausibilityBox,
  validateAffectedAreaGeoJson,
  validateBoundaryGeoJson,
} from './geo.ts';
import type { DomainStore } from './repository.ts';
import type {
  AffectedAreaRecord,
  CreateAffectedAreaInput,
  CreateBoundaryInput,
  CreateFarmInput,
  CreateSymptomInput,
  CreateVisitInput,
  DuplicateFarmCandidate,
  DuplicateSearchInput,
  FarmBoundaryRecord,
  FarmPublicDto,
  FarmRecord,
  UpdateFarmInput,
  VisitDto,
  VisitRecord,
  VisitReviewStatusEventRecord,
  VisitSymptomRecord,
} from './types.ts';
import {
  assertEnum,
  deriveShortCode,
  maskFarmerReference,
  parseIsoTimestamp,
  parseLatLonPair,
  parseOptionalEnum,
  parseOptionalIsoTimestamp,
  parseOptionalNumber,
  parseOptionalString,
  parseOptionalUuid,
  parseRequiredString,
  parseRequiredUuid,
} from './validators.ts';

function toScopeRecord(farm: FarmRecord): FarmResourceRecord {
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

export class GeospatialDomainService {
  private readonly store: DomainStore;
  private readonly authStore: AuthStore;
  private readonly resourceStore: ResourceScopeStore;
  private readonly audit: AuditLogger;
  private readonly now: () => Date;

  constructor(deps: {
    store: DomainStore;
    authStore: AuthStore;
    resourceStore: ResourceScopeStore;
    audit: AuditLogger;
    now?: () => Date;
  }) {
    this.store = deps.store;
    this.authStore = deps.authStore;
    this.resourceStore = deps.resourceStore;
    this.audit = deps.audit;
    this.now = deps.now ?? (() => new Date());
  }

  private mergeScopeAssignments(farm: FarmRecord): FarmRecord {
    const scopeFarm = this.resourceStore.getFarmById(farm.farmId);
    if (!scopeFarm) return farm;
    const mergedExperts = [
      ...new Set([
        ...farm.assignedExpertUserIds,
        ...scopeFarm.assignedExpertUserIds,
      ]),
    ];
    return { ...farm, assignedExpertUserIds: mergedExperts };
  }

  private toPublicFarmDto(
    actor: AuthenticatedActor,
    farm: FarmRecord,
  ): FarmPublicDto {
    const canSeeFarmerRef =
      actor.role === 'ADMINISTRATOR' ||
      (actor.role === 'FIELD_REPRESENTATIVE' && farm.ownerUserId === actor.userId);
    if (canSeeFarmerRef) {
      return { ...farm, farmerReferenceMasked: false };
    }
    return {
      ...farm,
      farmerReference: maskFarmerReference(farm.farmerReference),
      farmerReferenceMasked: farm.farmerReference !== null,
    };
  }

  private deny(
    actor: AuthenticatedActor,
    meta: RequestMetadata,
    targetType: string,
    targetId: string,
    attemptedAction: string,
  ): never {
    this.audit.record({
      action: 'ACCESS_DENIED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType,
      targetId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'DENIED',
      reasonCode: 'RESOURCE_OUT_OF_SCOPE',
      details: { attemptedAction },
    });
    throw new AppError(
      403,
      'RESOURCE_OUT_OF_SCOPE',
      'You are not authorized to access this resource.',
    );
  }

  private async getAuthorizedFarm(
    actor: AuthenticatedActor,
    farmId: string,
    meta: RequestMetadata,
    mode: 'read' | 'update',
  ): Promise<FarmRecord> {
    parseRequiredUuid(farmId, 'farmId');
    const raw = await this.store.getFarmById(farmId);
    if (!raw) {
      throw new AppError(404, 'NOT_FOUND', 'Farm not found.');
    }
    const farm = this.mergeScopeAssignments(raw);
    const scope = toScopeRecord(farm);
    const allowed =
      mode === 'read' ? canReadFarm(actor, scope) : canUpdateFarm(actor, scope);
    if (!allowed) {
      this.deny(actor, meta, 'FARM', farm.farmId, mode === 'read' ? 'READ_FARM' : 'UPDATE_FARM');
    }
    return farm;
  }

  private async buildVisitDto(visit: VisitRecord): Promise<VisitDto> {
    const events = await this.store.listVisitReviewStatusEvents(visit.visitId);
    const currentReviewStatus =
      events.length > 0 ? events[0].newStatus : visit.reviewStatus;
    const warnings: string[] = [];
    if (
      visit.latitude !== null &&
      visit.longitude !== null &&
      isOutsideSudanPlausibilityBox(visit.longitude, visit.latitude)
    ) {
      warnings.push('Visit coordinates fall outside typical Sudan geographic bounds.');
    }
    return { ...visit, currentReviewStatus, warnings };
  }

  // ---------------------------------------------------------------------------
  // Farms
  // ---------------------------------------------------------------------------

  public async createFarm(
    actor: AuthenticatedActor,
    input: CreateFarmInput,
    meta: RequestMetadata,
  ): Promise<{ farm: FarmPublicDto; warnings: string[] }> {
    if (!canCreateFarm(actor)) {
      this.deny(actor, meta, 'FARM', 'NEW', 'CREATE_FARM');
    }

    const farmId = parseOptionalUuid(input.farmId, 'farmId') ?? generateId();
    if (await this.store.getFarmById(farmId)) {
      throw new AppError(409, 'CONFLICT', 'A farm with this farmId already exists.');
    }

    const farmNameOrCode = parseRequiredString(input.farmNameOrCode, 'farmNameOrCode', 200);
    const state = parseRequiredString(input.state, 'state', 120);
    const locality = parseRequiredString(input.locality, 'locality', 120);
    const areaName = parseOptionalString(input.areaName, 'areaName', 200) ?? '';
    const farmerReference = parseOptionalString(input.farmerReference, 'farmerReference', 200);

    const { latitude, longitude } = parseLatLonPair(
      input.latitude,
      input.longitude,
      'farm location',
    );
    const gpsAccuracyMeters = parseOptionalNumber(
      input.gpsAccuracyMeters,
      'gpsAccuracyMeters',
      { min: 0 },
    );
    let locationQuality = parseOptionalEnum(
      input.locationQuality,
      LOCATION_QUALITIES,
      'locationQuality',
    );
    if (latitude !== null && longitude !== null && locationQuality === null) {
      locationQuality = suggestLocationQualityFromAccuracy(gpsAccuracyMeters);
    }
    if (locationQuality !== null) {
      enforceQualityIntegrity({
        declaredQuality: locationQuality,
        gpsAccuracyMeters,
      });
    }

    const locationCapturedAt = parseOptionalIsoTimestamp(
      input.locationCapturedAt,
      'locationCapturedAt',
    );
    const plantingDate = parseOptionalIsoTimestamp(input.plantingDate, 'plantingDate');
    const plantingDatePrecision = parseOptionalEnum(
      input.plantingDatePrecision,
      PLANTING_DATE_PRECISIONS,
      'plantingDatePrecision',
    );
    const farmAreaHectares = parseOptionalNumber(
      input.farmAreaHectares,
      'farmAreaHectares',
      { positiveOnly: true },
    );

    // SECURITY: Owner is strictly derived from validated token; only ADMIN may assign a rep.
    let ownerUserId = actor.userId;
    if (actor.role === 'ADMINISTRATOR' && input.ownerUserId !== undefined) {
      const requestedOwnerId = parseRequiredUuid(input.ownerUserId, 'ownerUserId');
      const owner = this.authStore.getUserById(requestedOwnerId);
      if (!owner || owner.role !== 'FIELD_REPRESENTATIVE') {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'ownerUserId must reference an existing FIELD_REPRESENTATIVE user.',
        );
      }
      ownerUserId = owner.userId;
    }

    const nowIso = this.now().toISOString();
    const registeredAt =
      parseOptionalIsoTimestamp(input.registeredAt, 'registeredAt') ?? nowIso;

    const record: FarmRecord = {
      farmId,
      shortCode: deriveShortCode(farmId),
      farmNameOrCode,
      farmerReference,
      state,
      locality,
      areaName,
      latitude,
      longitude,
      gpsAccuracyMeters,
      locationQuality,
      locationCapturedAt,
      cropType: parseOptionalString(input.cropType, 'cropType', 100),
      potatoVariety: parseOptionalString(input.potatoVariety, 'potatoVariety', 100),
      plantingDate,
      plantingDatePrecision,
      plantingDateSource: parseOptionalString(input.plantingDateSource, 'plantingDateSource', 120),
      farmAreaHectares,
      notes: parseOptionalString(input.notes, 'notes', 4000),
      // Server-controlled summary; never accepts client-supplied diagnosisSummaryStatus
      diagnosisSummaryStatus: 'UNEXAMINED',
      ownerUserId,
      assignedExpertUserIds: [],
      registeredAt,
      registeredByName:
        parseOptionalString(input.registeredByName, 'registeredByName', 200) ??
        actor.fullName,
      installationId:
        parseOptionalUuid(input.installationId, 'installationId') ??
        actor.installationId,
      createdAt: nowIso,
      updatedAt: nowIso,
      createdByUserId: actor.userId,
      updatedByUserId: actor.userId,
    };

    const saved = await this.store.createFarm(record);
    if (!this.resourceStore.getFarmById(saved.farmId)) {
      this.resourceStore.createFarm(toScopeRecord(saved));
    }

    const warnings: string[] = [];
    if (
      saved.latitude !== null &&
      saved.longitude !== null &&
      isOutsideSudanPlausibilityBox(saved.longitude, saved.latitude)
    ) {
      warnings.push('Farm coordinates fall outside typical Sudan geographic bounds.');
    }

    this.audit.record({
      action: 'FARM_CREATED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'FARM',
      targetId: saved.farmId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { ownerUserId: saved.ownerUserId, state: saved.state },
    });

    return { farm: this.toPublicFarmDto(actor, saved), warnings };
  }

  public async listFarms(actor: AuthenticatedActor): Promise<FarmPublicDto[]> {
    const all = await this.store.listFarms();
    return all
      .map((f) => this.mergeScopeAssignments(f))
      .filter((f) => canReadFarm(actor, toScopeRecord(f)))
      .map((f) => this.toPublicFarmDto(actor, f));
  }

  public async getFarmById(
    actor: AuthenticatedActor,
    farmId: string,
    meta: RequestMetadata,
  ): Promise<FarmPublicDto> {
    const farm = await this.getAuthorizedFarm(actor, farmId, meta, 'read');
    return this.toPublicFarmDto(actor, farm);
  }

  public async updateFarm(
    actor: AuthenticatedActor,
    farmId: string,
    input: UpdateFarmInput,
    meta: RequestMetadata,
  ): Promise<{ farm: FarmPublicDto; warnings: string[] }> {
    const existing = await this.getAuthorizedFarm(actor, farmId, meta, 'update');

    let latitude = existing.latitude;
    let longitude = existing.longitude;
    if (input.latitude !== undefined || input.longitude !== undefined) {
      const pair = parseLatLonPair(input.latitude, input.longitude, 'farm location');
      latitude = pair.latitude;
      longitude = pair.longitude;
    }

    const gpsAccuracyMeters =
      input.gpsAccuracyMeters !== undefined
        ? parseOptionalNumber(input.gpsAccuracyMeters, 'gpsAccuracyMeters', { min: 0 })
        : existing.gpsAccuracyMeters;

    let locationQuality =
      input.locationQuality !== undefined
        ? parseOptionalEnum(input.locationQuality, LOCATION_QUALITIES, 'locationQuality')
        : existing.locationQuality;

    if (latitude !== null && longitude !== null && locationQuality === null) {
      locationQuality = suggestLocationQualityFromAccuracy(gpsAccuracyMeters);
    }
    if (locationQuality !== null) {
      enforceQualityIntegrity({
        declaredQuality: locationQuality,
        gpsAccuracyMeters,
      });
    }

    const updatedRecord: FarmRecord = {
      ...existing,
      farmNameOrCode:
        input.farmNameOrCode !== undefined
          ? parseRequiredString(input.farmNameOrCode, 'farmNameOrCode', 200)
          : existing.farmNameOrCode,
      farmerReference:
        input.farmerReference !== undefined
          ? parseOptionalString(input.farmerReference, 'farmerReference', 200)
          : existing.farmerReference,
      areaName:
        input.areaName !== undefined
          ? parseOptionalString(input.areaName, 'areaName', 200) ?? ''
          : existing.areaName,
      latitude,
      longitude,
      gpsAccuracyMeters,
      locationQuality: latitude === null && longitude === null ? null : locationQuality,
      locationCapturedAt:
        input.locationCapturedAt !== undefined
          ? parseOptionalIsoTimestamp(input.locationCapturedAt, 'locationCapturedAt')
          : existing.locationCapturedAt,
      cropType:
        input.cropType !== undefined
          ? parseOptionalString(input.cropType, 'cropType', 100)
          : existing.cropType,
      potatoVariety:
        input.potatoVariety !== undefined
          ? parseOptionalString(input.potatoVariety, 'potatoVariety', 100)
          : existing.potatoVariety,
      plantingDate:
        input.plantingDate !== undefined
          ? parseOptionalIsoTimestamp(input.plantingDate, 'plantingDate')
          : existing.plantingDate,
      plantingDatePrecision:
        input.plantingDatePrecision !== undefined
          ? parseOptionalEnum(
              input.plantingDatePrecision,
              PLANTING_DATE_PRECISIONS,
              'plantingDatePrecision',
            )
          : existing.plantingDatePrecision,
      plantingDateSource:
        input.plantingDateSource !== undefined
          ? parseOptionalString(input.plantingDateSource, 'plantingDateSource', 120)
          : existing.plantingDateSource,
      farmAreaHectares:
        input.farmAreaHectares !== undefined
          ? parseOptionalNumber(input.farmAreaHectares, 'farmAreaHectares', {
              positiveOnly: true,
            })
          : existing.farmAreaHectares,
      notes:
        input.notes !== undefined
          ? parseOptionalString(input.notes, 'notes', 4000)
          : existing.notes,
      updatedAt: this.now().toISOString(),
      updatedByUserId: actor.userId,
    };

    const saved = await this.store.updateFarm(updatedRecord);
    if (this.resourceStore.getFarmById(saved.farmId)) {
      this.resourceStore.updateFarm(toScopeRecord(saved));
    }

    const warnings: string[] = [];
    if (
      saved.latitude !== null &&
      saved.longitude !== null &&
      isOutsideSudanPlausibilityBox(saved.longitude, saved.latitude)
    ) {
      warnings.push('Farm coordinates fall outside typical Sudan geographic bounds.');
    }

    this.audit.record({
      action: 'FARM_UPDATED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'FARM',
      targetId: saved.farmId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
    });

    return { farm: this.toPublicFarmDto(actor, saved), warnings };
  }

  /**
   * Authorized duplicate-farm detection. Strictly read-only: NEVER merges or alters UUIDs.
   * Field representatives & experts only see candidates within their authorized scope.
   */
  public async findDuplicateCandidates(
    actor: AuthenticatedActor,
    input: DuplicateSearchInput,
    meta: RequestMetadata,
  ): Promise<{ candidates: DuplicateFarmCandidate[]; autoMerged: false }> {
    const excludeFarmId = input.excludeFarmId
      ? parseRequiredUuid(input.excludeFarmId, 'excludeFarmId')
      : undefined;

    let latitude: number | null = null;
    let longitude: number | null = null;
    if (input.latitude !== undefined || input.longitude !== undefined) {
      const pair = parseLatLonPair(
        input.latitude,
        input.longitude,
        'duplicate search location',
      );
      latitude = pair.latitude;
      longitude = pair.longitude;
    }

    const radiusMeters =
      input.radiusMeters !== undefined
        ? parseOptionalNumber(input.radiusMeters, 'radiusMeters', {
            min: 10,
            max: 5000,
          }) ?? 500
        : 500;
    const limit =
      input.limit !== undefined
        ? Math.min(50, Math.max(1, Math.trunc(input.limit)))
        : 10;

    if (
      latitude === null &&
      !input.farmNameOrCode?.trim() &&
      !(input.state?.trim() && input.locality?.trim())
    ) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Provide coordinates (latitude & longitude), farmNameOrCode, or state & locality.',
      );
    }

    const rawCandidates = await this.store.findDuplicateFarmCandidates({
      excludeFarmId,
      farmNameOrCode: input.farmNameOrCode?.trim(),
      state: input.state?.trim(),
      locality: input.locality?.trim(),
      latitude,
      longitude,
      radiusMeters,
      limit: 50,
    });

    // Enforce authorization scope on returned candidates (no unauthorized enumeration)
    const authorizedCandidates: DuplicateFarmCandidate[] = [];
    for (const candidate of rawCandidates) {
      const full = await this.store.getFarmById(candidate.farmId);
      if (!full) continue;
      const merged = this.mergeScopeAssignments(full);
      if (canReadFarm(actor, toScopeRecord(merged))) {
        authorizedCandidates.push(candidate);
        if (authorizedCandidates.length >= limit) break;
      }
    }

    this.audit.record({
      action: 'DUPLICATE_FARM_CHECK',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'FARM',
      targetId: excludeFarmId ?? 'SEARCH',
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { candidateCount: authorizedCandidates.length, radiusMeters },
    });

    return { candidates: authorizedCandidates, autoMerged: false };
  }

  // ---------------------------------------------------------------------------
  // Boundaries (Versioned, Polygon & MultiPolygon, Original Preserved)
  // ---------------------------------------------------------------------------

  public async createBoundary(
    actor: AuthenticatedActor,
    farmId: string,
    input: CreateBoundaryInput,
    meta: RequestMetadata,
  ): Promise<FarmBoundaryRecord> {
    const farm = await this.getAuthorizedFarm(actor, farmId, meta, 'update');

    const boundaryId = parseOptionalUuid(input.boundaryId, 'boundaryId') ?? generateId();
    const boundarySource = assertEnum(
      input.boundarySource,
      BOUNDARY_SOURCES,
      'boundarySource',
    );
    const boundaryQuality = assertEnum(
      input.boundaryQuality,
      LOCATION_QUALITIES,
      'boundaryQuality',
    );
    enforceQualityIntegrity({
      declaredQuality: boundaryQuality,
      source: boundarySource,
    });

    const parsed = validateBoundaryGeoJson(input.geometry, input.srid);
    const capturedAt = parseIsoTimestamp(input.capturedAt, 'capturedAt');
    const nowIso = this.now().toISOString();

    const saved = await this.store.createBoundaryVersion({
      boundaryId,
      farmId: farm.farmId,
      label: parseOptionalString(input.label, 'label', 160),
      geometryType: parsed.geometryType as FarmBoundaryRecord['geometryType'],
      rawGeoJson: parsed.rawGeoJson,
      srid: 4326,
      isGeometryValid: parsed.isValid,
      geometryValidationReason: parsed.validationReason,
      serverAreaHectares: parsed.areaHectares,
      serverCentroidLat: parsed.centroidLat,
      serverCentroidLon: parsed.centroidLon,
      clientAreaHectares: parseOptionalNumber(
        input.clientAreaHectares,
        'clientAreaHectares',
        { min: 0 },
      ),
      clientCentroidLat: parseOptionalNumber(
        input.clientCentroidLat,
        'clientCentroidLat',
        { min: -90, max: 90 },
      ),
      clientCentroidLon: parseOptionalNumber(
        input.clientCentroidLon,
        'clientCentroidLon',
        { min: -180, max: 180 },
      ),
      boundarySource,
      boundaryQuality,
      capturedAt,
      notes: parseOptionalString(input.notes, 'notes', 4000),
      isCurrent: true,
      installationId:
        parseOptionalUuid(input.installationId, 'installationId') ??
        actor.installationId,
      createdAt: nowIso,
      serverReceivedAt: nowIso,
      createdByUserId: actor.userId,
    });

    const warnings = [...parsed.warnings];
    if (!parsed.isValid) {
      warnings.push(
        `Geometry topology warning preserved without alteration: ${parsed.validationReason ?? 'invalid geometry'}`,
      );
    }

    this.audit.record({
      action: 'FARM_BOUNDARY_VERSION_CREATED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'FARM_BOUNDARY',
      targetId: saved.boundaryId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: {
        farmId: farm.farmId,
        versionNumber: saved.versionNumber,
        geometryType: saved.geometryType,
        boundaryQuality: saved.boundaryQuality,
        isGeometryValid: saved.isGeometryValid,
      },
    });

    return { ...saved, warnings };
  }

  public async listBoundaries(
    actor: AuthenticatedActor,
    farmId: string,
    meta: RequestMetadata,
  ): Promise<FarmBoundaryRecord[]> {
    await this.getAuthorizedFarm(actor, farmId, meta, 'read');
    return this.store.listBoundaryVersions(farmId);
  }

  public async getCurrentBoundary(
    actor: AuthenticatedActor,
    farmId: string,
    meta: RequestMetadata,
  ): Promise<FarmBoundaryRecord | null> {
    await this.getAuthorizedFarm(actor, farmId, meta, 'read');
    return this.store.getCurrentBoundary(farmId);
  }

  // ---------------------------------------------------------------------------
  // Visits (Strictly Immutable Historical Records)
  // ---------------------------------------------------------------------------

  public async createVisit(
    actor: AuthenticatedActor,
    farmId: string,
    input: CreateVisitInput,
    meta: RequestMetadata,
  ): Promise<{ visit: VisitDto; replayed: boolean }> {
    const farm = await this.getAuthorizedFarm(actor, farmId, meta, 'update');

    const idempotencyKey = parseOptionalString(
      input.idempotencyKey,
      'idempotencyKey',
      200,
    );
    if (idempotencyKey) {
      const prior = await this.store.getVisitByIdempotencyKey(
        actor.userId,
        idempotencyKey,
      );
      if (prior) {
        if (prior.farmId !== farm.farmId) {
          throw new AppError(
            409,
            'CONFLICT',
            'Idempotency key already used for a different farm.',
          );
        }
        return { visit: await this.buildVisitDto(prior), replayed: true };
      }
    }

    const visitId = parseOptionalUuid(input.visitId, 'visitId') ?? generateId();
    const existingById = await this.store.getVisitById(visitId);
    if (existingById) {
      // Never overwrite an earlier visit with a new visit!
      throw new AppError(
        409,
        'CONFLICT',
        'A visit with this visitId already exists. Historical visits are immutable and cannot be overwritten.',
      );
    }

    const visitedAt = parseIsoTimestamp(input.visitedAt, 'visitedAt');
    const { latitude, longitude } = parseLatLonPair(
      input.latitude,
      input.longitude,
      'visit location',
    );
    const gpsAccuracyMeters = parseOptionalNumber(
      input.gpsAccuracyMeters,
      'gpsAccuracyMeters',
      { min: 0 },
    );
    let locationQuality = parseOptionalEnum(
      input.locationQuality,
      LOCATION_QUALITIES,
      'locationQuality',
    );
    if (latitude !== null && longitude !== null && locationQuality === null) {
      locationQuality = suggestLocationQualityFromAccuracy(gpsAccuracyMeters);
    }
    if (locationQuality !== null) {
      enforceQualityIntegrity({
        declaredQuality: locationQuality,
        gpsAccuracyMeters,
      });
    }

    const growthStage = assertEnum(
      input.growthStage,
      POTATO_GROWTH_STAGES,
      'growthStage',
    );
    const symptomStatus = assertEnum(
      input.symptomStatus,
      SYMPTOM_STATUSES,
      'symptomStatus',
    );
    const symptomSeverity = parseOptionalEnum(
      input.symptomSeverity,
      SYMPTOM_SEVERITIES,
      'symptomSeverity',
    );
    const firstSymptomObservedAt = parseOptionalIsoTimestamp(
      input.firstSymptomObservedAt,
      'firstSymptomObservedAt',
    );
    const observationSource = assertEnum(
      input.observationSource,
      OBSERVATION_SOURCES,
      'observationSource',
    );
    const reviewStatus =
      parseOptionalEnum(
        input.reviewStatus,
        EXPERT_REVIEW_WORKFLOW_STATUSES,
        'reviewStatus',
      ) ?? 'PENDING_EXPERT_REVIEW';
    const syncStatus =
      parseOptionalEnum(input.syncStatus, SYNC_STATUSES, 'syncStatus') ??
      'UPLOADED';

    const nowIso = this.now().toISOString();
    const visit: VisitRecord = {
      visitId,
      farmId: farm.farmId,
      visitedAt,
      // SECURITY: Representative identity always derived from validated token
      recordedByUserId: actor.userId,
      recordedByName: actor.fullName,
      latitude,
      longitude,
      gpsAccuracyMeters,
      locationQuality: latitude === null && longitude === null ? null : locationQuality,
      locationCapturedAt: parseOptionalIsoTimestamp(
        input.locationCapturedAt,
        'locationCapturedAt',
      ),
      growthStage,
      symptomStatus,
      symptomSeverity,
      firstSymptomObservedAt,
      observationSource,
      fieldNotes: parseOptionalString(input.fieldNotes, 'fieldNotes', 4000),
      reviewStatus,
      syncStatus,
      idempotencyKey,
      clientCreatedAt: parseOptionalIsoTimestamp(
        input.clientCreatedAt,
        'clientCreatedAt',
      ),
      installationId:
        parseOptionalUuid(input.installationId, 'installationId') ??
        actor.installationId,
      serverReceivedAt: nowIso,
      createdByUserId: actor.userId,
    };

    const saved = await this.store.createVisit(visit);
    await this.store.appendVisitReviewStatusEvent({
      eventId: generateId(),
      visitId: saved.visitId,
      farmId: saved.farmId,
      previousStatus: null,
      newStatus: saved.reviewStatus,
      reason: 'Initial visit recorded',
      changedByUserId: actor.userId,
      changedAt: nowIso,
    });

    this.audit.record({
      action: 'VISIT_CREATED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'VISIT',
      targetId: saved.visitId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { farmId: saved.farmId, symptomStatus: saved.symptomStatus },
    });

    return { visit: await this.buildVisitDto(saved), replayed: false };
  }

  public async listVisitsByFarm(
    actor: AuthenticatedActor,
    farmId: string,
    meta: RequestMetadata,
  ): Promise<VisitDto[]> {
    await this.getAuthorizedFarm(actor, farmId, meta, 'read');
    const visits = await this.store.listVisitsByFarm(farmId);
    return Promise.all(visits.map((v) => this.buildVisitDto(v)));
  }

  public async getVisitById(
    actor: AuthenticatedActor,
    visitId: string,
    meta: RequestMetadata,
  ): Promise<{
    visit: VisitDto;
    symptoms: VisitSymptomRecord[];
    affectedAreas: AffectedAreaRecord[];
    reviewStatusHistory: VisitReviewStatusEventRecord[];
  }> {
    parseRequiredUuid(visitId, 'visitId');
    const visit = await this.store.getVisitById(visitId);
    if (!visit) {
      throw new AppError(404, 'NOT_FOUND', 'Visit not found.');
    }
    await this.getAuthorizedFarm(actor, visit.farmId, meta, 'read');

    const [visitDto, symptoms, affectedAreas, reviewStatusHistory] =
      await Promise.all([
        this.buildVisitDto(visit),
        this.store.listSymptomsByVisit(visit.visitId),
        this.store.listAffectedAreasByVisit(visit.visitId),
        this.store.listVisitReviewStatusEvents(visit.visitId),
      ]);

    return { visit: visitDto, symptoms, affectedAreas, reviewStatusHistory };
  }

  /**
   * Append-only review status transition (never mutates the immutable visits row).
   * Only assigned AGRICULTURAL_EXPERT or ADMINISTRATOR may transition review status.
   */
  public async appendVisitReviewStatus(
    actor: AuthenticatedActor,
    visitId: string,
    input: { status: ExpertReviewWorkflowStatus; reason?: string | null },
    meta: RequestMetadata,
  ): Promise<VisitReviewStatusEventRecord> {
    parseRequiredUuid(visitId, 'visitId');
    const visit = await this.store.getVisitById(visitId);
    if (!visit) {
      throw new AppError(404, 'NOT_FOUND', 'Visit not found.');
    }
    const farm = this.mergeScopeAssignments(
      (await this.store.getFarmById(visit.farmId))!,
    );
    const allowed =
      actor.role === 'ADMINISTRATOR' ||
      isExpertAssignedToFarm(actor, toScopeRecord(farm));
    if (!allowed) {
      this.deny(actor, meta, 'VISIT', visit.visitId, 'UPDATE_VISIT_REVIEW_STATUS');
    }

    const newStatus = assertEnum(
      input.status,
      EXPERT_REVIEW_WORKFLOW_STATUSES,
      'status',
    );
    const history = await this.store.listVisitReviewStatusEvents(visit.visitId);
    const previousStatus = history.length > 0 ? history[0].newStatus : visit.reviewStatus;

    const event = await this.store.appendVisitReviewStatusEvent({
      eventId: generateId(),
      visitId: visit.visitId,
      farmId: visit.farmId,
      previousStatus,
      newStatus,
      reason: parseOptionalString(input.reason, 'reason', 1000),
      changedByUserId: actor.userId,
      changedAt: this.now().toISOString(),
    });

    this.audit.record({
      action: 'VISIT_REVIEW_STATUS_CHANGED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'VISIT',
      targetId: visit.visitId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { previousStatus, newStatus },
    });

    return event;
  }

  // ---------------------------------------------------------------------------
  // Visit Symptoms (Append-Only)
  // ---------------------------------------------------------------------------

  public async createSymptom(
    actor: AuthenticatedActor,
    visitId: string,
    input: CreateSymptomInput,
    meta: RequestMetadata,
  ): Promise<VisitSymptomRecord> {
    parseRequiredUuid(visitId, 'visitId');
    const visit = await this.store.getVisitById(visitId);
    if (!visit) {
      throw new AppError(404, 'NOT_FOUND', 'Visit not found.');
    }
    await this.getAuthorizedFarm(actor, visit.farmId, meta, 'update');

    const symptomId = parseOptionalUuid(input.symptomId, 'symptomId') ?? generateId();
    if (await this.store.getSymptomById(symptomId)) {
      throw new AppError(409, 'CONFLICT', 'A symptom with this symptomId already exists.');
    }

    const nowIso = this.now().toISOString();
    const saved = await this.store.createSymptom({
      symptomId,
      farmId: visit.farmId,
      visitId: visit.visitId,
      category: assertEnum(input.category, SYMPTOM_CATEGORIES, 'category'),
      affectedPart: parseOptionalString(input.affectedPart, 'affectedPart', 120),
      description: parseRequiredString(input.description, 'description', 2000),
      severity: parseOptionalEnum(input.severity, SYMPTOM_SEVERITIES, 'severity'),
      notes: parseOptionalString(input.notes, 'notes', 2000),
      installationId:
        parseOptionalUuid(input.installationId, 'installationId') ??
        actor.installationId,
      observedAt: parseOptionalIsoTimestamp(input.observedAt, 'observedAt'),
      createdAt: nowIso,
      serverReceivedAt: nowIso,
      createdByUserId: actor.userId,
    });

    this.audit.record({
      action: 'VISIT_SYMPTOM_CREATED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'VISIT_SYMPTOM',
      targetId: saved.symptomId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { farmId: saved.farmId, visitId: saved.visitId, category: saved.category },
    });

    return saved;
  }

  public async listSymptomsByVisit(
    actor: AuthenticatedActor,
    visitId: string,
    meta: RequestMetadata,
  ): Promise<VisitSymptomRecord[]> {
    parseRequiredUuid(visitId, 'visitId');
    const visit = await this.store.getVisitById(visitId);
    if (!visit) {
      throw new AppError(404, 'NOT_FOUND', 'Visit not found.');
    }
    await this.getAuthorizedFarm(actor, visit.farmId, meta, 'read');
    return this.store.listSymptomsByVisit(visit.visitId);
  }

  // ---------------------------------------------------------------------------
  // Affected Areas (Multiple Spatial Geometries per Visit)
  // ---------------------------------------------------------------------------

  public async createAffectedArea(
    actor: AuthenticatedActor,
    visitId: string,
    input: CreateAffectedAreaInput,
    meta: RequestMetadata,
  ): Promise<AffectedAreaRecord> {
    parseRequiredUuid(visitId, 'visitId');
    const visit = await this.store.getVisitById(visitId);
    if (!visit) {
      throw new AppError(404, 'NOT_FOUND', 'Visit not found.');
    }
    await this.getAuthorizedFarm(actor, visit.farmId, meta, 'update');

    const areaId = parseOptionalUuid(input.areaId, 'areaId') ?? generateId();
    if (await this.store.getAffectedAreaById(areaId)) {
      throw new AppError(
        409,
        'CONFLICT',
        'An affected area with this areaId already exists.',
      );
    }

    const areaType = assertEnum(input.areaType, AFFECTED_AREA_TYPES, 'areaType');
    const geometryQuality = assertEnum(
      input.geometryQuality,
      LOCATION_QUALITIES,
      'geometryQuality',
    );
    const parsed = validateAffectedAreaGeoJson(input.geometry, input.srid);
    const capturedAt = parseIsoTimestamp(input.capturedAt, 'capturedAt');
    const nowIso = this.now().toISOString();

    const saved = await this.store.createAffectedArea({
      areaId,
      farmId: visit.farmId,
      visitId: visit.visitId,
      areaType,
      geometryType: parsed.geometryType,
      rawGeoJson: parsed.rawGeoJson,
      srid: 4326,
      isGeometryValid: parsed.isValid,
      geometryValidationReason: parsed.validationReason,
      serverAreaHectares: parsed.areaHectares,
      serverCentroidLat: parsed.centroidLat,
      serverCentroidLon: parsed.centroidLon,
      clientAreaHectares: parseOptionalNumber(
        input.clientAreaHectares,
        'clientAreaHectares',
        { min: 0 },
      ),
      geometryQuality,
      capturedAt,
      description: parseOptionalString(input.description, 'description', 2000),
      notes: parseOptionalString(input.notes, 'notes', 4000),
      installationId:
        parseOptionalUuid(input.installationId, 'installationId') ??
        actor.installationId,
      createdAt: nowIso,
      serverReceivedAt: nowIso,
      createdByUserId: actor.userId,
    });

    const warnings = [...parsed.warnings];
    if (!parsed.isValid) {
      warnings.push(
        `Geometry topology warning preserved without alteration: ${parsed.validationReason ?? 'invalid geometry'}`,
      );
    }

    this.audit.record({
      action: 'AFFECTED_AREA_CREATED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'AFFECTED_AREA',
      targetId: saved.areaId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: {
        farmId: saved.farmId,
        visitId: saved.visitId,
        areaType: saved.areaType,
        geometryType: saved.geometryType,
        geometryQuality: saved.geometryQuality,
      },
    });

    return { ...saved, warnings };
  }

  public async listAffectedAreasByVisit(
    actor: AuthenticatedActor,
    visitId: string,
    meta: RequestMetadata,
  ): Promise<AffectedAreaRecord[]> {
    parseRequiredUuid(visitId, 'visitId');
    const visit = await this.store.getVisitById(visitId);
    if (!visit) {
      throw new AppError(404, 'NOT_FOUND', 'Visit not found.');
    }
    await this.getAuthorizedFarm(actor, visit.farmId, meta, 'read');
    return this.store.listAffectedAreasByVisit(visit.visitId);
  }

  public async listAffectedAreasByFarm(
    actor: AuthenticatedActor,
    farmId: string,
    meta: RequestMetadata,
  ): Promise<AffectedAreaRecord[]> {
    await this.getAuthorizedFarm(actor, farmId, meta, 'read');
    return this.store.listAffectedAreasByFarm(farmId);
  }
}
