import type { AuditLogger } from '../auth/audit.ts';
import { canReadFarm, canUpdateFarm } from '../auth/authorization.ts';
import { generateId } from '../auth/crypto.ts';
import { AppError } from '../auth/errors.ts';
import type { ResourceScopeStore } from '../auth/store.ts';
import type {
  AuthenticatedActor,
  FarmResourceRecord,
  RequestMetadata,
} from '../auth/types.ts';
import {
  LOCATION_QUALITIES,
  suggestLocationQualityFromAccuracy,
} from '../domain/enums.ts';
import { enforceQualityIntegrity } from '../domain/geo.ts';
import type { DomainStore } from '../domain/repository.ts';
import {
  parseLatLonPair,
  parseOptionalEnum,
  parseOptionalIsoTimestamp,
  parseOptionalNumber,
  parseOptionalString,
  parseOptionalUuid,
  parseRequiredUuid,
} from '../domain/validators.ts';
import type { ObjectStorageAdapter } from './objectStorage.ts';
import type { MediaListFilter, MediaStore } from './repository.ts';
import {
  loadMediaConfig,
  PHOTO_SLOT_TYPES,
  toPublicMediaDto,
  type InitiateResumableUploadInput,
  type MediaCategoryRule,
  type MediaConfig,
  type MediaMetadataInput,
  type MediaObjectRecord,
  type MediaUploadFailureRecord,
  type MediaUploadSessionRecord,
  type PublicMediaDto,
  type PublicUploadSessionDto,
} from './types.ts';
import {
  extensionForMimeType,
  normalizeMediaCategory,
  parseOptionalSha256,
  parseRequiredSha256,
  sha256Hex,
  validateBinaryContent,
  validateDeclaredMimeForCategory,
} from './validation.ts';

function toScopeFromDomainFarm(farm: {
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

export interface MediaUploadResult {
  accepted: true;
  replayed: boolean;
  mediaId: string;
  storageRef: string;
  retainLocalCopy: true;
  media: PublicMediaDto;
}

export class MediaService {
  private readonly store: MediaStore;
  private readonly storage: ObjectStorageAdapter;
  private readonly domainStore: DomainStore;
  private readonly resourceStore: ResourceScopeStore;
  private readonly audit: AuditLogger;
  private readonly config: MediaConfig;

  constructor(deps: {
    store: MediaStore;
    storage: ObjectStorageAdapter;
    domainStore: DomainStore;
    resourceStore: ResourceScopeStore;
    audit: AuditLogger;
    config?: Partial<MediaConfig>;
  }) {
    this.store = deps.store;
    this.storage = deps.storage;
    this.domainStore = deps.domainStore;
    this.resourceStore = deps.resourceStore;
    this.audit = deps.audit;
    this.config = loadMediaConfig(deps.config);
  }

  private async resolveFarmScope(farmId: string): Promise<FarmResourceRecord | null> {
    const scopeFarm = this.resourceStore.getFarmById(farmId);
    const domainFarm = await this.domainStore.getFarmById(farmId);
    if (!domainFarm && !scopeFarm) return null;
    if (domainFarm && scopeFarm) {
      return {
        ...toScopeFromDomainFarm(domainFarm),
        assignedExpertUserIds: [
          ...new Set([
            ...domainFarm.assignedExpertUserIds,
            ...scopeFarm.assignedExpertUserIds,
          ]),
        ],
      };
    }
    return domainFarm ? toScopeFromDomainFarm(domainFarm) : scopeFarm;
  }

  private maxBytesForCategory(category: MediaCategoryRule): number {
    const isDocAllowed = category.allowedMimeTypes.includes('application/pdf');
    const globalCap = isDocAllowed
      ? this.config.maxDocumentBytes
      : this.config.maxImageBytes;
    return Math.min(category.maxFileSizeBytes, globalCap);
  }

  private buildObjectKey(
    categoryCode: string,
    farmId: string,
    mediaId: string,
    ext: string,
  ): string {
    const safeCategory = categoryCode.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const datePrefix = this.config.now().toISOString().slice(0, 10);
    return `${safeCategory}/${datePrefix}/${farmId}/${mediaId}.${ext}`;
  }

  public async recordFailure(params: {
    actor?: AuthenticatedActor | null;
    meta: RequestMetadata;
    uploadId?: string | null;
    mediaCategory?: string | null;
    clientEntityId?: string | null;
    idempotencyKey?: string | null;
    farmId?: string | null;
    reasonCode: string;
    message: string;
  }): Promise<MediaUploadFailureRecord> {
    const failure = await this.store.logUploadFailure({
      failureId: generateId(),
      requestId: params.meta.requestId,
      uploadId: params.uploadId ?? null,
      actorUserId: params.actor?.userId ?? null,
      installationId: params.actor?.installationId ?? null,
      mediaCategory: params.mediaCategory ?? null,
      clientEntityId: params.clientEntityId ?? null,
      idempotencyKey: params.idempotencyKey ?? null,
      farmId: params.farmId ?? null,
      reasonCode: params.reasonCode,
      message: params.message,
      // Never instruct client to delete local copy on upload failure
      retainLocalCopy: true,
      createdAt: this.config.now().toISOString(),
    });

    this.audit.record({
      action: 'MEDIA_UPLOAD_FAILED',
      actorUserId: params.actor?.userId ?? null,
      actorRole: params.actor?.role ?? null,
      targetType: 'MEDIA',
      targetId: params.uploadId ?? params.clientEntityId ?? 'UPLOAD',
      installationId: params.actor?.installationId ?? null,
      ipAddress: params.meta.ipAddress,
      userAgent: params.meta.userAgent,
      requestId: params.meta.requestId,
      outcome: 'FAILED',
      reasonCode: params.reasonCode,
      details: {
        mediaCategory: params.mediaCategory ?? null,
        farmId: params.farmId ?? null,
        retainLocalCopy: true,
      },
    });
    return failure;
  }

  private async validateAndAuthorizeMetadata(
    actor: AuthenticatedActor,
    input: MediaMetadataInput,
    meta: RequestMetadata,
  ) {
    const categoryCode = normalizeMediaCategory(input.mediaCategory ?? '');
    if (!categoryCode) {
      throw new AppError(400, 'VALIDATION_ERROR', 'mediaCategory is required.');
    }
    const category = await this.store.getCategory(categoryCode);
    if (!category) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Unsupported or inactive media category '${categoryCode}'.`,
      );
    }

    const farmId = parseRequiredUuid(input.farmId, 'farmId');
    const farmScope = await this.resolveFarmScope(farmId);
    if (!farmScope) {
      throw new AppError(404, 'NOT_FOUND', 'Linked farm not found.');
    }
    if (!canUpdateFarm(actor, farmScope)) {
      this.audit.record({
        action: 'ACCESS_DENIED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: 'FARM',
        targetId: farmId,
        installationId: actor.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'RESOURCE_OUT_OF_SCOPE',
        details: { attemptedAction: 'UPLOAD_MEDIA' },
      });
      throw new AppError(
        403,
        'RESOURCE_OUT_OF_SCOPE',
        'You are not authorized to upload media for this farm.',
      );
    }

    const visitId = parseOptionalUuid(input.visitId, 'visitId');
    const treatmentId = parseOptionalUuid(input.treatmentId, 'treatmentId');
    const followUpId = parseOptionalUuid(input.followUpId, 'followUpId');
    const requestId = parseOptionalUuid(input.requestId, 'requestId');

    if (category.requiresVisit && !visitId) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `visitId is required for media category '${category.categoryCode}'.`,
      );
    }
    if (category.requiresReviewRequest && !requestId) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `requestId is required for media category '${category.categoryCode}'.`,
      );
    }
    if (category.requiresFollowUp && !followUpId) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `followUpId is required for media category '${category.categoryCode}'.`,
      );
    }

    if (visitId) {
      const visit = await this.domainStore.getVisitById(visitId);
      if (!visit) {
        throw new AppError(404, 'NOT_FOUND', 'Linked visit not found.');
      }
      if (visit.farmId !== farmId) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'visitId does not belong to the specified farmId.',
        );
      }
    }

    if (requestId) {
      const reviewRequest = this.resourceStore.getReviewRequestById(requestId);
      if (reviewRequest && reviewRequest.farmId !== farmId) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'requestId does not belong to the specified farmId.',
        );
      }
    }

    const photoSlotType = parseOptionalEnum(
      input.photoSlotType,
      PHOTO_SLOT_TYPES,
      'photoSlotType',
    );
    const { latitude, longitude } = parseLatLonPair(
      input.latitude,
      input.longitude,
      'media location',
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
      enforceQualityIntegrity({ declaredQuality: locationQuality, gpsAccuracyMeters });
    }

    const declaredMimeType = validateDeclaredMimeForCategory(
      category,
      input.declaredMimeType,
    );
    const contentSha256 = parseRequiredSha256(
      input.contentSha256,
      'contentSha256 (X-Content-SHA256)',
    );
    const originalSha256 = parseOptionalSha256(
      input.originalSha256,
      'originalSha256 (X-Original-SHA256)',
    );
    const originalFileSizeBytes = parseOptionalNumber(
      input.originalFileSizeBytes,
      'originalFileSizeBytes',
      { positiveOnly: true },
    );

    return {
      category,
      clientEntityId: parseOptionalUuid(input.clientEntityId, 'clientEntityId'),
      farmId,
      visitId,
      treatmentId,
      followUpId,
      requestId,
      photoSlotType,
      capturedAt: parseOptionalIsoTimestamp(input.capturedAt, 'capturedAt'),
      latitude,
      longitude,
      gpsAccuracyMeters,
      locationQuality: latitude === null && longitude === null ? null : locationQuality,
      notes: parseOptionalString(input.notes, 'notes', 2000),
      declaredMimeType,
      contentSha256,
      originalSha256,
      originalFileSizeBytes:
        originalFileSizeBytes !== null ? Math.trunc(originalFileSizeBytes) : null,
      idempotencyKey: parseOptionalString(input.idempotencyKey, 'idempotencyKey', 200),
      installationId:
        parseOptionalUuid(input.installationId, 'installationId') ??
        actor.installationId,
      maxAllowedBytes: this.maxBytesForCategory(category),
    };
  }

  private async checkDuplicateUpload(
    actor: AuthenticatedActor,
    idempotencyKey: string | null,
    clientEntityId: string | null,
    contentSha256: string,
  ): Promise<MediaUploadResult | null> {
    if (idempotencyKey) {
      const priorByKey = await this.store.getMediaByIdempotencyKey(
        actor.userId,
        idempotencyKey,
      );
      if (priorByKey) {
        if (priorByKey.contentSha256 !== contentSha256) {
          throw new AppError(
            409,
            'CONFLICT',
            'Idempotency-Key was already used with different file content (SHA-256 mismatch).',
          );
        }
        return {
          accepted: true,
          replayed: true,
          mediaId: priorByKey.mediaId,
          storageRef: priorByKey.storageRef,
          retainLocalCopy: true,
          media: toPublicMediaDto(priorByKey),
        };
      }
    }

    if (clientEntityId) {
      const priorByEntity = await this.store.getMediaByClientEntityAndHash(
        actor.userId,
        clientEntityId,
        contentSha256,
      );
      if (priorByEntity) {
        return {
          accepted: true,
          replayed: true,
          mediaId: priorByEntity.mediaId,
          storageRef: priorByEntity.storageRef,
          retainLocalCopy: true,
          media: toPublicMediaDto(priorByEntity),
        };
      }
    }

    return null;
  }

  // ---------------------------------------------------------------------------
  // 1. Direct Single-Shot Binary Upload
  // ---------------------------------------------------------------------------
  public async uploadSingle(
    actor: AuthenticatedActor,
    input: MediaMetadataInput,
    bytes: Buffer,
    meta: RequestMetadata,
  ): Promise<MediaUploadResult> {
    try {
      const validated = await this.validateAndAuthorizeMetadata(actor, input, meta);

      const dup = await this.checkDuplicateUpload(
        actor,
        validated.idempotencyKey,
        validated.clientEntityId,
        validated.contentSha256,
      );
      if (dup) return dup;

      const contentCheck = validateBinaryContent({
        bytes,
        category: validated.category,
        declaredMimeType: validated.declaredMimeType,
        expectedContentSha256: validated.contentSha256,
        maxAllowedBytes: validated.maxAllowedBytes,
      });

      const mediaId = generateId();
      const storageRef = `media://${mediaId}`;
      const objectKey = this.buildObjectKey(
        validated.category.categoryCode,
        validated.farmId,
        mediaId,
        contentCheck.extension,
      );

      const stored = await this.storage.putObject({
        bucket: this.config.bucketName,
        key: objectKey,
        body: bytes,
        contentType: contentCheck.detectedMimeType,
        metadata: {
          'media-id': mediaId,
          'content-sha256': contentCheck.actualSha256,
        },
      });

      const nowIso = this.config.now().toISOString();
      const record: MediaObjectRecord = {
        mediaId,
        clientEntityId: validated.clientEntityId,
        mediaCategory: validated.category.categoryCode,
        storageRef,
        farmId: validated.farmId,
        visitId: validated.visitId,
        treatmentId: validated.treatmentId,
        followUpId: validated.followUpId,
        requestId: validated.requestId,
        photoSlotType: validated.photoSlotType,
        capturedAt: validated.capturedAt,
        latitude: validated.latitude,
        longitude: validated.longitude,
        gpsAccuracyMeters: validated.gpsAccuracyMeters,
        locationQuality: validated.locationQuality,
        notes: validated.notes,
        uploadedByUserId: actor.userId,
        installationId: validated.installationId,
        declaredMimeType: validated.declaredMimeType,
        detectedMimeType: contentCheck.detectedMimeType,
        fileSizeBytes: bytes.length,
        originalFileSizeBytes: validated.originalFileSizeBytes,
        contentSha256: contentCheck.actualSha256,
        originalSha256: validated.originalSha256,
        isCompressed:
          validated.originalSha256 !== null &&
          validated.originalSha256 !== contentCheck.actualSha256,
        storageProvider: this.storage.providerName,
        bucketName: stored.bucket,
        objectKey: stored.key,
        etag: stored.etag,
        idempotencyKey: validated.idempotencyKey,
        status: 'ACTIVE',
        createdAt: nowIso,
        serverReceivedAt: nowIso,
      };

      let saved: MediaObjectRecord;
      try {
        saved = await this.store.createMediaObject(record);
      } catch (err) {
        await this.storage.deleteObject({ bucket: stored.bucket, key: stored.key });
        throw err;
      }

      this.audit.record({
        action: 'MEDIA_UPLOADED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: 'MEDIA',
        targetId: saved.mediaId,
        installationId: actor.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'ALLOWED',
        details: {
          farmId: saved.farmId,
          mediaCategory: saved.mediaCategory,
          fileSizeBytes: saved.fileSizeBytes,
          isCompressed: saved.isCompressed,
        },
      });

      return {
        accepted: true,
        replayed: false,
        mediaId: saved.mediaId,
        storageRef: saved.storageRef,
        retainLocalCopy: true,
        media: toPublicMediaDto(saved),
      };
    } catch (err) {
      const appErr = err instanceof AppError ? err : null;
      await this.recordFailure({
        actor,
        meta,
        mediaCategory: input.mediaCategory ?? null,
        clientEntityId: input.clientEntityId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        farmId: input.farmId ?? null,
        reasonCode: appErr?.code ?? 'INTERNAL_ERROR',
        message: appErr?.message ?? 'Unexpected error during media upload.',
      });
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Resumable / Chunked Upload Protocol
  // ---------------------------------------------------------------------------
  private async toPublicSessionDto(
    session: MediaUploadSessionRecord,
  ): Promise<PublicUploadSessionDto> {
    const parts = await this.store.listUploadParts(session.uploadId);
    return {
      uploadId: session.uploadId,
      mediaId: session.mediaId,
      mediaCategory: session.mediaCategory,
      status: session.status,
      expectedMimeType: session.expectedMimeType,
      expectedSizeBytes: session.expectedSizeBytes,
      bytesReceived: session.bytesReceived,
      expectedContentSha256: session.expectedContentSha256,
      originalSha256: session.originalSha256,
      uploadedParts: parts.map((p) => ({
        partNumber: p.partNumber,
        byteLength: p.byteLength,
        partSha256: p.partSha256,
        uploadedAt: p.uploadedAt,
      })),
      expiresAt: session.expiresAt,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      completedAt: session.completedAt,
      failureReason: session.failureReason,
      retainLocalCopy: true,
    };
  }

  public async initiateResumableUpload(
    actor: AuthenticatedActor,
    input: InitiateResumableUploadInput,
    meta: RequestMetadata,
  ): Promise<{ session?: PublicUploadSessionDto; existing?: MediaUploadResult }> {
    try {
      const validated = await this.validateAndAuthorizeMetadata(actor, input, meta);
      const expectedSizeBytes = parseOptionalNumber(
        input.expectedSizeBytes,
        'expectedSizeBytes',
        { positiveOnly: true },
      );
      if (expectedSizeBytes === null) {
        throw new AppError(400, 'VALIDATION_ERROR', 'expectedSizeBytes is required.');
      }
      if (expectedSizeBytes > validated.maxAllowedBytes) {
        throw new AppError(
          413,
          'VALIDATION_ERROR',
          `expectedSizeBytes (${expectedSizeBytes}) exceeds maximum allowed (${validated.maxAllowedBytes} bytes).`,
        );
      }

      const dup = await this.checkDuplicateUpload(
        actor,
        validated.idempotencyKey,
        validated.clientEntityId,
        validated.contentSha256,
      );
      if (dup) {
        return { existing: dup };
      }

      const uploadId = generateId();
      const mediaId = generateId();
      const ext = extensionForMimeType(validated.declaredMimeType);
      const objectKey = this.buildObjectKey(
        validated.category.categoryCode,
        validated.farmId,
        mediaId,
        ext,
      );

      const mpu = await this.storage.createMultipartUpload({
        bucket: this.config.bucketName,
        key: objectKey,
        contentType: validated.declaredMimeType,
      });

      const nowMs = this.config.now().getTime();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAt = new Date(
        nowMs + this.config.uploadSessionTtlSeconds * 1000,
      ).toISOString();

      const session = await this.store.createUploadSession({
        uploadId,
        mediaId,
        clientEntityId: validated.clientEntityId,
        mediaCategory: validated.category.categoryCode,
        farmId: validated.farmId,
        visitId: validated.visitId,
        treatmentId: validated.treatmentId,
        followUpId: validated.followUpId,
        requestId: validated.requestId,
        photoSlotType: validated.photoSlotType,
        capturedAt: validated.capturedAt,
        latitude: validated.latitude,
        longitude: validated.longitude,
        gpsAccuracyMeters: validated.gpsAccuracyMeters,
        locationQuality: validated.locationQuality,
        notes: validated.notes,
        uploadedByUserId: actor.userId,
        installationId: validated.installationId,
        expectedMimeType: validated.declaredMimeType,
        expectedSizeBytes: Math.trunc(expectedSizeBytes),
        originalFileSizeBytes: validated.originalFileSizeBytes,
        expectedContentSha256: validated.contentSha256,
        originalSha256: validated.originalSha256,
        idempotencyKey: validated.idempotencyKey,
        bucketName: this.config.bucketName,
        objectKey,
        s3UploadId: mpu.uploadId,
        bytesReceived: 0,
        status: 'INITIATED',
        failureReason: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        expiresAt,
        completedAt: null,
      });

      return { session: await this.toPublicSessionDto(session) };
    } catch (err) {
      const appErr = err instanceof AppError ? err : null;
      await this.recordFailure({
        actor,
        meta,
        mediaCategory: input.mediaCategory ?? null,
        clientEntityId: input.clientEntityId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        farmId: input.farmId ?? null,
        reasonCode: appErr?.code ?? 'INTERNAL_ERROR',
        message: appErr?.message ?? 'Failed to initiate resumable upload.',
      });
      throw err;
    }
  }

  private async getOwnedUploadSession(
    actor: AuthenticatedActor,
    uploadId: string,
    meta: RequestMetadata,
  ): Promise<MediaUploadSessionRecord> {
    parseRequiredUuid(uploadId, 'uploadId');
    const session = await this.store.getUploadSessionById(uploadId);
    if (!session) {
      throw new AppError(404, 'NOT_FOUND', 'Upload session not found.');
    }
    if (actor.role !== 'ADMINISTRATOR' && session.uploadedByUserId !== actor.userId) {
      this.audit.record({
        action: 'ACCESS_DENIED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: 'MEDIA_UPLOAD_SESSION',
        targetId: uploadId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'RESOURCE_OUT_OF_SCOPE',
      });
      throw new AppError(
        403,
        'RESOURCE_OUT_OF_SCOPE',
        'You are not authorized to access this upload session.',
      );
    }
    return session;
  }

  public async getUploadSession(
    actor: AuthenticatedActor,
    uploadId: string,
    meta: RequestMetadata,
  ): Promise<PublicUploadSessionDto> {
    const session = await this.getOwnedUploadSession(actor, uploadId, meta);
    return this.toPublicSessionDto(session);
  }

  public async uploadPart(
    actor: AuthenticatedActor,
    uploadId: string,
    partNumber: number,
    bytes: Buffer,
    partSha256Header: string | null,
    meta: RequestMetadata,
  ): Promise<PublicUploadSessionDto> {
    const session = await this.getOwnedUploadSession(actor, uploadId, meta);
    if (session.status !== 'INITIATED' && session.status !== 'IN_PROGRESS') {
      throw new AppError(
        409,
        'CONFLICT',
        `Upload session is in '${session.status}' status and cannot accept parts.`,
      );
    }
    if (Date.parse(session.expiresAt) < this.config.now().getTime()) {
      await this.store.updateUploadSession({
        ...session,
        status: 'EXPIRED',
        updatedAt: this.config.now().toISOString(),
      });
      throw new AppError(410, 'CONFLICT', 'Upload session has expired.');
    }
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10_000) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'partNumber must be an integer between 1 and 10000.',
      );
    }
    if (bytes.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Upload part body cannot be empty.');
    }
    if (bytes.length > this.config.maxPartBytes) {
      throw new AppError(
        413,
        'VALIDATION_ERROR',
        `Part size (${bytes.length} bytes) exceeds maximum part size (${this.config.maxPartBytes} bytes).`,
      );
    }

    const actualPartHash = sha256Hex(bytes);
    if (partSha256Header) {
      const expectedPartHash = parseRequiredSha256(partSha256Header, 'X-Part-SHA256');
      if (expectedPartHash !== actualPartHash) {
        await this.recordFailure({
          actor,
          meta,
          uploadId: session.uploadId,
          mediaCategory: session.mediaCategory,
          clientEntityId: session.clientEntityId,
          idempotencyKey: session.idempotencyKey,
          farmId: session.farmId,
          reasonCode: 'PART_HASH_MISMATCH',
          message: `SHA-256 mismatch on upload part ${partNumber}.`,
        });
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          `SHA-256 verification failed for part ${partNumber}.`,
        );
      }
    }

    const uploaded = await this.storage.uploadPart({
      bucket: session.bucketName,
      key: session.objectKey,
      uploadId: session.s3UploadId!,
      partNumber,
      body: bytes,
    });

    const nowIso = this.config.now().toISOString();
    await this.store.upsertUploadPart({
      uploadId: session.uploadId,
      partNumber,
      byteLength: bytes.length,
      partSha256: actualPartHash,
      partEtag: uploaded.etag,
      uploadedAt: nowIso,
    });

    const parts = await this.store.listUploadParts(session.uploadId);
    const totalBytes = parts.reduce((sum, p) => sum + p.byteLength, 0);
    if (totalBytes > session.expectedSizeBytes) {
      await this.recordFailure({
        actor,
        meta,
        uploadId: session.uploadId,
        mediaCategory: session.mediaCategory,
        clientEntityId: session.clientEntityId,
        idempotencyKey: session.idempotencyKey,
        farmId: session.farmId,
        reasonCode: 'SIZE_EXCEEDED',
        message: 'Uploaded parts exceed expectedSizeBytes.',
      });
      throw new AppError(
        413,
        'VALIDATION_ERROR',
        'Total uploaded bytes exceed expectedSizeBytes.',
      );
    }

    const updated = await this.store.updateUploadSession({
      ...session,
      bytesReceived: totalBytes,
      status: 'IN_PROGRESS',
      updatedAt: nowIso,
    });

    return this.toPublicSessionDto(updated);
  }

  public async completeResumableUpload(
    actor: AuthenticatedActor,
    uploadId: string,
    meta: RequestMetadata,
  ): Promise<MediaUploadResult> {
    const session = await this.getOwnedUploadSession(actor, uploadId, meta);
    if (session.status === 'COMPLETED') {
      const existing = await this.store.getMediaObjectById(session.mediaId);
      if (existing) {
        return {
          accepted: true,
          replayed: true,
          mediaId: existing.mediaId,
          storageRef: existing.storageRef,
          retainLocalCopy: true,
          media: toPublicMediaDto(existing),
        };
      }
    }
    if (session.status !== 'IN_PROGRESS' && session.status !== 'INITIATED') {
      throw new AppError(
        409,
        'CONFLICT',
        `Upload session cannot be completed from status '${session.status}'.`,
      );
    }

    const parts = await this.store.listUploadParts(session.uploadId);
    if (parts.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'No parts have been uploaded yet.');
    }

    const totalBytes = parts.reduce((sum, p) => sum + p.byteLength, 0);
    if (totalBytes !== session.expectedSizeBytes) {
      const msg = `Incomplete upload: received ${totalBytes} of ${session.expectedSizeBytes} expected bytes.`;
      await this.recordFailure({
        actor,
        meta,
        uploadId: session.uploadId,
        mediaCategory: session.mediaCategory,
        clientEntityId: session.clientEntityId,
        idempotencyKey: session.idempotencyKey,
        farmId: session.farmId,
        reasonCode: 'INCOMPLETE_UPLOAD',
        message: msg,
      });
      throw new AppError(400, 'VALIDATION_ERROR', msg);
    }

    const completed = await this.storage.completeMultipartUpload({
      bucket: session.bucketName,
      key: session.objectKey,
      uploadId: session.s3UploadId!,
      parts: parts.map((p) => ({ partNumber: p.partNumber, etag: p.partEtag })),
    });

    const assembled = await this.storage.getObject({
      bucket: session.bucketName,
      key: session.objectKey,
    });
    if (!assembled) {
      throw new AppError(500, 'INTERNAL_ERROR', 'Assembled media object missing.');
    }

    const category = await this.store.getCategory(session.mediaCategory);
    if (!category) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Media category no longer active.');
    }

    try {
      const contentCheck = validateBinaryContent({
        bytes: assembled.body,
        category,
        declaredMimeType: session.expectedMimeType,
        expectedContentSha256: session.expectedContentSha256,
        maxAllowedBytes: this.maxBytesForCategory(category),
      });

      const nowIso = this.config.now().toISOString();
      const record: MediaObjectRecord = {
        mediaId: session.mediaId,
        clientEntityId: session.clientEntityId,
        mediaCategory: session.mediaCategory,
        storageRef: `media://${session.mediaId}`,
        farmId: session.farmId,
        visitId: session.visitId,
        treatmentId: session.treatmentId,
        followUpId: session.followUpId,
        requestId: session.requestId,
        photoSlotType: session.photoSlotType,
        capturedAt: session.capturedAt,
        latitude: session.latitude,
        longitude: session.longitude,
        gpsAccuracyMeters: session.gpsAccuracyMeters,
        locationQuality: session.locationQuality,
        notes: session.notes,
        uploadedByUserId: session.uploadedByUserId,
        installationId: session.installationId,
        declaredMimeType: session.expectedMimeType,
        detectedMimeType: contentCheck.detectedMimeType,
        fileSizeBytes: assembled.body.length,
        originalFileSizeBytes: session.originalFileSizeBytes,
        contentSha256: contentCheck.actualSha256,
        originalSha256: session.originalSha256,
        isCompressed:
          session.originalSha256 !== null &&
          session.originalSha256 !== contentCheck.actualSha256,
        storageProvider: this.storage.providerName,
        bucketName: session.bucketName,
        objectKey: session.objectKey,
        etag: completed.etag,
        idempotencyKey: session.idempotencyKey,
        status: 'ACTIVE',
        createdAt: nowIso,
        serverReceivedAt: nowIso,
      };

      const saved = await this.store.createMediaObject(record);
      await this.store.updateUploadSession({
        ...session,
        bytesReceived: assembled.body.length,
        status: 'COMPLETED',
        updatedAt: nowIso,
        completedAt: nowIso,
      });

      this.audit.record({
        action: 'MEDIA_RESUMABLE_UPLOAD_COMPLETED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: 'MEDIA',
        targetId: saved.mediaId,
        installationId: actor.installationId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'ALLOWED',
        details: {
          uploadId: session.uploadId,
          partsCount: parts.length,
          fileSizeBytes: saved.fileSizeBytes,
        },
      });

      return {
        accepted: true,
        replayed: false,
        mediaId: saved.mediaId,
        storageRef: saved.storageRef,
        retainLocalCopy: true,
        media: toPublicMediaDto(saved),
      };
    } catch (err) {
      await this.storage.deleteObject({
        bucket: session.bucketName,
        key: session.objectKey,
      });
      const appErr = err instanceof AppError ? err : null;
      await this.store.updateUploadSession({
        ...session,
        status: 'FAILED',
        failureReason: appErr?.message ?? 'Final integrity verification failed.',
        updatedAt: this.config.now().toISOString(),
      });
      await this.recordFailure({
        actor,
        meta,
        uploadId: session.uploadId,
        mediaCategory: session.mediaCategory,
        clientEntityId: session.clientEntityId,
        idempotencyKey: session.idempotencyKey,
        farmId: session.farmId,
        reasonCode: appErr?.code ?? 'INTEGRITY_ERROR',
        message: appErr?.message ?? 'Final integrity verification failed.',
      });
      throw err;
    }
  }

  public async abortResumableUpload(
    actor: AuthenticatedActor,
    uploadId: string,
    meta: RequestMetadata,
  ): Promise<void> {
    const session = await this.getOwnedUploadSession(actor, uploadId, meta);
    if (session.status === 'COMPLETED') {
      throw new AppError(409, 'CONFLICT', 'Cannot abort a completed upload session.');
    }
    if (session.s3UploadId) {
      await this.storage.abortMultipartUpload({
        bucket: session.bucketName,
        key: session.objectKey,
        uploadId: session.s3UploadId,
      });
    }
    await this.store.updateUploadSession({
      ...session,
      status: 'ABORTED',
      updatedAt: this.config.now().toISOString(),
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Authorized Read & Binary Download
  // ---------------------------------------------------------------------------
  public async getMediaMetadata(
    actor: AuthenticatedActor,
    mediaId: string,
    meta: RequestMetadata,
  ): Promise<PublicMediaDto> {
    parseRequiredUuid(mediaId, 'mediaId');
    const record = await this.store.getMediaObjectById(mediaId);
    if (!record) {
      throw new AppError(404, 'NOT_FOUND', 'Media object not found.');
    }
    const farmScope = await this.resolveFarmScope(record.farmId);
    if (!farmScope || !canReadFarm(actor, farmScope)) {
      this.audit.record({
        action: 'ACCESS_DENIED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: 'MEDIA',
        targetId: mediaId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'RESOURCE_OUT_OF_SCOPE',
      });
      throw new AppError(
        403,
        'RESOURCE_OUT_OF_SCOPE',
        'You are not authorized to access this media object.',
      );
    }
    return toPublicMediaDto(record);
  }

  public async downloadMediaBinary(
    actor: AuthenticatedActor,
    mediaId: string,
    meta: RequestMetadata,
  ): Promise<{
    media: MediaObjectRecord;
    bytes: Buffer;
    filename: string;
  }> {
    parseRequiredUuid(mediaId, 'mediaId');
    const record = await this.store.getMediaObjectById(mediaId);
    if (!record) {
      throw new AppError(404, 'NOT_FOUND', 'Media object not found.');
    }
    const farmScope = await this.resolveFarmScope(record.farmId);
    if (!farmScope || !canReadFarm(actor, farmScope)) {
      this.audit.record({
        action: 'ACCESS_DENIED',
        actorUserId: actor.userId,
        actorRole: actor.role,
        targetType: 'MEDIA_DOWNLOAD',
        targetId: mediaId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        requestId: meta.requestId,
        outcome: 'DENIED',
        reasonCode: 'RESOURCE_OUT_OF_SCOPE',
      });
      throw new AppError(
        403,
        'RESOURCE_OUT_OF_SCOPE',
        'You are not authorized to download this media object.',
      );
    }

    const stored = await this.storage.getObject({
      bucket: record.bucketName,
      key: record.objectKey,
    });
    if (!stored) {
      throw new AppError(404, 'NOT_FOUND', 'Stored media binary was not found.');
    }

    const ext = extensionForMimeType(record.detectedMimeType);
    this.audit.record({
      action: 'MEDIA_DOWNLOADED',
      actorUserId: actor.userId,
      actorRole: actor.role,
      targetType: 'MEDIA',
      targetId: record.mediaId,
      installationId: actor.installationId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      requestId: meta.requestId,
      outcome: 'ALLOWED',
      details: { farmId: record.farmId, fileSizeBytes: stored.body.length },
    });

    return {
      media: record,
      bytes: stored.body,
      // Safe server-generated download filename (zero client path traversal)
      filename: `${record.mediaId}.${ext}`,
    };
  }

  public async listAuthorizedMedia(
    actor: AuthenticatedActor,
    filter: MediaListFilter,
  ): Promise<PublicMediaDto[]> {
    const items = await this.store.listMediaObjects(filter);
    const allowed: PublicMediaDto[] = [];
    for (const item of items) {
      const farmScope = await this.resolveFarmScope(item.farmId);
      if (farmScope && canReadFarm(actor, farmScope)) {
        allowed.push(toPublicMediaDto(item));
      }
    }
    return allowed;
  }

  public async listUploadFailuresForAdmin(
    actor: AuthenticatedActor,
    limit?: number,
  ): Promise<MediaUploadFailureRecord[]> {
    if (actor.role !== 'ADMINISTRATOR') {
      throw new AppError(403, 'FORBIDDEN', 'Administrator access is required.');
    }
    return this.store.listUploadFailures(limit);
  }
}
