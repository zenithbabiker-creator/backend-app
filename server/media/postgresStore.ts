import type { SqlExecutor } from '../domain/repository.ts';
import type { MediaListFilter, MediaStore } from './repository.ts';
import type {
  MediaCategoryRule,
  MediaObjectRecord,
  MediaUploadFailureRecord,
  MediaUploadPartRecord,
  MediaUploadSessionRecord,
} from './types.ts';

interface CategoryRow {
  category_code: string;
  display_name: string;
  allowed_mime_types: string[];
  max_file_size_bytes: number | string;
  requires_visit: boolean;
  requires_review_req: boolean;
  requires_followup: boolean;
  is_active: boolean;
}

interface MediaObjectRow {
  media_id: string;
  client_entity_id: string | null;
  media_category: string;
  storage_ref: string;
  farm_id: string;
  visit_id: string | null;
  treatment_id: string | null;
  followup_id: string | null;
  request_id: string | null;
  photo_slot_type: MediaObjectRecord['photoSlotType'];
  captured_at: string | Date | null;
  latitude: number | null;
  longitude: number | null;
  gps_accuracy_meters: number | null;
  location_quality: MediaObjectRecord['locationQuality'];
  notes: string | null;
  uploaded_by_user_id: string;
  installation_id: string | null;
  declared_mime_type: string;
  detected_mime_type: string;
  file_size_bytes: number | string;
  original_file_size_bytes: number | string | null;
  content_sha256: string;
  original_sha256: string | null;
  is_compressed: boolean;
  storage_provider: string;
  bucket_name: string;
  object_key: string;
  etag: string | null;
  idempotency_key: string | null;
  status: MediaObjectRecord['status'];
  created_at: string | Date;
  server_received_at: string | Date;
}

interface UploadSessionRow {
  upload_id: string;
  media_id: string;
  client_entity_id: string | null;
  media_category: string;
  farm_id: string;
  visit_id: string | null;
  treatment_id: string | null;
  followup_id: string | null;
  request_id: string | null;
  photo_slot_type: MediaUploadSessionRecord['photoSlotType'];
  captured_at: string | Date | null;
  latitude: number | null;
  longitude: number | null;
  gps_accuracy_meters: number | null;
  location_quality: MediaUploadSessionRecord['locationQuality'];
  notes: string | null;
  uploaded_by_user_id: string;
  installation_id: string | null;
  expected_mime_type: string;
  expected_size_bytes: number | string;
  original_file_size_bytes: number | string | null;
  expected_content_sha256: string;
  original_sha256: string | null;
  idempotency_key: string | null;
  bucket_name: string;
  object_key: string;
  s3_upload_id: string | null;
  bytes_received: number | string;
  status: MediaUploadSessionRecord['status'];
  failure_reason: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  expires_at: string | Date;
  completed_at: string | Date | null;
}

interface UploadPartRow {
  upload_id: string;
  part_number: number;
  byte_length: number | string;
  part_sha256: string;
  part_etag: string;
  uploaded_at: string | Date;
}

interface FailureRow {
  failure_id: string;
  request_id: string | null;
  upload_id: string | null;
  actor_user_id: string | null;
  installation_id: string | null;
  media_category: string | null;
  client_entity_id: string | null;
  idempotency_key: string | null;
  farm_id: string | null;
  reason_code: string;
  message: string;
  created_at: string | Date;
}

function toIso(val: string | Date): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function toNullableIso(val: string | Date | null): string | null {
  return val === null ? null : toIso(val);
}

function mapCategory(r: CategoryRow): MediaCategoryRule {
  return {
    categoryCode: r.category_code,
    displayName: r.display_name,
    allowedMimeTypes: [...r.allowed_mime_types],
    maxFileSizeBytes: Number(r.max_file_size_bytes),
    requiresVisit: r.requires_visit,
    requiresReviewRequest: r.requires_review_req,
    requiresFollowUp: r.requires_followup,
    isActive: r.is_active,
  };
}

function mapMediaObject(r: MediaObjectRow): MediaObjectRecord {
  return {
    mediaId: r.media_id,
    clientEntityId: r.client_entity_id,
    mediaCategory: r.media_category,
    storageRef: r.storage_ref,
    farmId: r.farm_id,
    visitId: r.visit_id,
    treatmentId: r.treatment_id,
    followUpId: r.followup_id,
    requestId: r.request_id,
    photoSlotType: r.photo_slot_type,
    capturedAt: toNullableIso(r.captured_at),
    latitude: r.latitude,
    longitude: r.longitude,
    gpsAccuracyMeters: r.gps_accuracy_meters,
    locationQuality: r.location_quality,
    notes: r.notes,
    uploadedByUserId: r.uploaded_by_user_id,
    installationId: r.installation_id,
    declaredMimeType: r.declared_mime_type,
    detectedMimeType: r.detected_mime_type,
    fileSizeBytes: Number(r.file_size_bytes),
    originalFileSizeBytes:
      r.original_file_size_bytes !== null
        ? Number(r.original_file_size_bytes)
        : null,
    contentSha256: r.content_sha256,
    originalSha256: r.original_sha256,
    isCompressed: r.is_compressed,
    storageProvider: r.storage_provider,
    bucketName: r.bucket_name,
    objectKey: r.object_key,
    etag: r.etag,
    idempotencyKey: r.idempotency_key,
    status: r.status,
    createdAt: toIso(r.created_at),
    serverReceivedAt: toIso(r.server_received_at),
  };
}

function mapSession(r: UploadSessionRow): MediaUploadSessionRecord {
  return {
    uploadId: r.upload_id,
    mediaId: r.media_id,
    clientEntityId: r.client_entity_id,
    mediaCategory: r.media_category,
    farmId: r.farm_id,
    visitId: r.visit_id,
    treatmentId: r.treatment_id,
    followUpId: r.followup_id,
    requestId: r.request_id,
    photoSlotType: r.photo_slot_type,
    capturedAt: toNullableIso(r.captured_at),
    latitude: r.latitude,
    longitude: r.longitude,
    gpsAccuracyMeters: r.gps_accuracy_meters,
    locationQuality: r.location_quality,
    notes: r.notes,
    uploadedByUserId: r.uploaded_by_user_id,
    installationId: r.installation_id,
    expectedMimeType: r.expected_mime_type,
    expectedSizeBytes: Number(r.expected_size_bytes),
    originalFileSizeBytes:
      r.original_file_size_bytes !== null
        ? Number(r.original_file_size_bytes)
        : null,
    expectedContentSha256: r.expected_content_sha256,
    originalSha256: r.original_sha256,
    idempotencyKey: r.idempotency_key,
    bucketName: r.bucket_name,
    objectKey: r.object_key,
    s3UploadId: r.s3_upload_id,
    bytesReceived: Number(r.bytes_received),
    status: r.status,
    failureReason: r.failure_reason,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
    expiresAt: toIso(r.expires_at),
    completedAt: toNullableIso(r.completed_at),
  };
}

function mapPart(r: UploadPartRow): MediaUploadPartRecord {
  return {
    uploadId: r.upload_id,
    partNumber: r.part_number,
    byteLength: Number(r.byte_length),
    partSha256: r.part_sha256,
    partEtag: r.part_etag,
    uploadedAt: toIso(r.uploaded_at),
  };
}

function mapFailure(r: FailureRow): MediaUploadFailureRecord {
  return {
    failureId: r.failure_id,
    requestId: r.request_id,
    uploadId: r.upload_id,
    actorUserId: r.actor_user_id,
    installationId: r.installation_id,
    mediaCategory: r.media_category,
    clientEntityId: r.client_entity_id,
    idempotencyKey: r.idempotency_key,
    farmId: r.farm_id,
    reasonCode: r.reason_code,
    message: r.message,
    retainLocalCopy: true,
    createdAt: toIso(r.created_at),
  };
}

/**
 * Strictly parameterized self-hosted PostgreSQL MediaStore implementation.
 */
export class PostgresMediaStore implements MediaStore {
  constructor(private readonly db: SqlExecutor) {}

  public async getCategory(categoryCode: string): Promise<MediaCategoryRule | null> {
    const res = await this.db.query<CategoryRow>(
      'SELECT * FROM media_categories WHERE category_code = $1 AND is_active = TRUE LIMIT 1',
      [categoryCode],
    );
    return res.rows[0] ? mapCategory(res.rows[0]) : null;
  }

  public async listCategories(): Promise<MediaCategoryRule[]> {
    const res = await this.db.query<CategoryRow>(
      'SELECT * FROM media_categories WHERE is_active = TRUE ORDER BY category_code ASC',
    );
    return res.rows.map(mapCategory);
  }

  public async createMediaObject(
    record: MediaObjectRecord,
  ): Promise<MediaObjectRecord> {
    const res = await this.db.query<MediaObjectRow>(
      `INSERT INTO media_objects (
        media_id, client_entity_id, media_category, storage_ref,
        farm_id, visit_id, treatment_id, followup_id, request_id, photo_slot_type,
        captured_at, latitude, longitude, gps_accuracy_meters, location_quality, notes,
        uploaded_by_user_id, installation_id,
        declared_mime_type, detected_mime_type, file_size_bytes, original_file_size_bytes,
        content_sha256, original_sha256, is_compressed,
        storage_provider, bucket_name, object_key, etag,
        idempotency_key, status, created_at, server_received_at
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16,
        $17, $18,
        $19, $20, $21, $22,
        $23, $24, $25,
        $26, $27, $28, $29,
        $30, $31, $32, NOW()
      ) RETURNING *`,
      [
        record.mediaId,
        record.clientEntityId,
        record.mediaCategory,
        record.storageRef,
        record.farmId,
        record.visitId,
        record.treatmentId,
        record.followUpId,
        record.requestId,
        record.photoSlotType,
        record.capturedAt,
        record.latitude,
        record.longitude,
        record.gpsAccuracyMeters,
        record.locationQuality,
        record.notes,
        record.uploadedByUserId,
        record.installationId,
        record.declaredMimeType,
        record.detectedMimeType,
        record.fileSizeBytes,
        record.originalFileSizeBytes,
        record.contentSha256,
        record.originalSha256,
        record.isCompressed,
        record.storageProvider,
        record.bucketName,
        record.objectKey,
        record.etag,
        record.idempotencyKey,
        record.status,
        record.createdAt,
      ],
    );
    return mapMediaObject(res.rows[0]);
  }

  public async getMediaObjectById(
    mediaId: string,
  ): Promise<MediaObjectRecord | null> {
    const res = await this.db.query<MediaObjectRow>(
      'SELECT * FROM media_objects WHERE media_id = $1 LIMIT 1',
      [mediaId],
    );
    return res.rows[0] ? mapMediaObject(res.rows[0]) : null;
  }

  public async getMediaByIdempotencyKey(
    uploadedByUserId: string,
    idempotencyKey: string,
  ): Promise<MediaObjectRecord | null> {
    const res = await this.db.query<MediaObjectRow>(
      `SELECT * FROM media_objects
       WHERE uploaded_by_user_id = $1 AND idempotency_key = $2
       LIMIT 1`,
      [uploadedByUserId, idempotencyKey],
    );
    return res.rows[0] ? mapMediaObject(res.rows[0]) : null;
  }

  public async getMediaByClientEntityAndHash(
    uploadedByUserId: string,
    clientEntityId: string,
    contentSha256: string,
  ): Promise<MediaObjectRecord | null> {
    const res = await this.db.query<MediaObjectRow>(
      `SELECT * FROM media_objects
       WHERE uploaded_by_user_id = $1 AND client_entity_id = $2 AND content_sha256 = $3
       LIMIT 1`,
      [uploadedByUserId, clientEntityId, contentSha256],
    );
    return res.rows[0] ? mapMediaObject(res.rows[0]) : null;
  }

  public async listMediaObjects(
    filter: MediaListFilter,
  ): Promise<MediaObjectRecord[]> {
    const clauses: string[] = [];
    const params: unknown[] = [];

    const push = (col: string, val: string | undefined) => {
      if (!val) return;
      params.push(val);
      clauses.push(`${col} = $${params.length}`);
    };

    push('farm_id', filter.farmId);
    push('visit_id', filter.visitId);
    push('treatment_id', filter.treatmentId);
    push('followup_id', filter.followUpId);
    push('request_id', filter.requestId);
    push('media_category', filter.mediaCategory);

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await this.db.query<MediaObjectRow>(
      `SELECT * FROM media_objects ${where} ORDER BY created_at DESC`,
      params,
    );
    return res.rows.map(mapMediaObject);
  }

  public async createUploadSession(
    session: MediaUploadSessionRecord,
  ): Promise<MediaUploadSessionRecord> {
    const res = await this.db.query<UploadSessionRow>(
      `INSERT INTO media_upload_sessions (
        upload_id, media_id, client_entity_id, media_category,
        farm_id, visit_id, treatment_id, followup_id, request_id, photo_slot_type,
        captured_at, latitude, longitude, gps_accuracy_meters, location_quality, notes,
        uploaded_by_user_id, installation_id,
        expected_mime_type, expected_size_bytes, original_file_size_bytes,
        expected_content_sha256, original_sha256, idempotency_key,
        bucket_name, object_key, s3_upload_id,
        bytes_received, status, failure_reason,
        created_at, updated_at, expires_at, completed_at
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14, $15, $16,
        $17, $18,
        $19, $20, $21,
        $22, $23, $24,
        $25, $26, $27,
        $28, $29, $30,
        $31, $32, $33, $34
      ) RETURNING *`,
      [
        session.uploadId,
        session.mediaId,
        session.clientEntityId,
        session.mediaCategory,
        session.farmId,
        session.visitId,
        session.treatmentId,
        session.followUpId,
        session.requestId,
        session.photoSlotType,
        session.capturedAt,
        session.latitude,
        session.longitude,
        session.gpsAccuracyMeters,
        session.locationQuality,
        session.notes,
        session.uploadedByUserId,
        session.installationId,
        session.expectedMimeType,
        session.expectedSizeBytes,
        session.originalFileSizeBytes,
        session.expectedContentSha256,
        session.originalSha256,
        session.idempotencyKey,
        session.bucketName,
        session.objectKey,
        session.s3UploadId,
        session.bytesReceived,
        session.status,
        session.failureReason,
        session.createdAt,
        session.updatedAt,
        session.expiresAt,
        session.completedAt,
      ],
    );
    return mapSession(res.rows[0]);
  }

  public async getUploadSessionById(
    uploadId: string,
  ): Promise<MediaUploadSessionRecord | null> {
    const res = await this.db.query<UploadSessionRow>(
      'SELECT * FROM media_upload_sessions WHERE upload_id = $1 LIMIT 1',
      [uploadId],
    );
    return res.rows[0] ? mapSession(res.rows[0]) : null;
  }

  public async updateUploadSession(
    session: MediaUploadSessionRecord,
  ): Promise<MediaUploadSessionRecord> {
    const res = await this.db.query<UploadSessionRow>(
      `UPDATE media_upload_sessions SET
        bytes_received = $2,
        status = $3,
        failure_reason = $4,
        updated_at = $5,
        completed_at = $6
      WHERE upload_id = $1
      RETURNING *`,
      [
        session.uploadId,
        session.bytesReceived,
        session.status,
        session.failureReason,
        session.updatedAt,
        session.completedAt,
      ],
    );
    return mapSession(res.rows[0]);
  }

  public async upsertUploadPart(
    part: MediaUploadPartRecord,
  ): Promise<MediaUploadPartRecord> {
    const res = await this.db.query<UploadPartRow>(
      `INSERT INTO media_upload_parts (
        upload_id, part_number, byte_length, part_sha256, part_etag, uploaded_at
      ) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (upload_id, part_number) DO UPDATE SET
        byte_length = EXCLUDED.byte_length,
        part_sha256 = EXCLUDED.part_sha256,
        part_etag = EXCLUDED.part_etag,
        uploaded_at = EXCLUDED.uploaded_at
      RETURNING *`,
      [
        part.uploadId,
        part.partNumber,
        part.byteLength,
        part.partSha256,
        part.partEtag,
        part.uploadedAt,
      ],
    );
    return mapPart(res.rows[0]);
  }

  public async listUploadParts(
    uploadId: string,
  ): Promise<MediaUploadPartRecord[]> {
    const res = await this.db.query<UploadPartRow>(
      `SELECT * FROM media_upload_parts
       WHERE upload_id = $1
       ORDER BY part_number ASC`,
      [uploadId],
    );
    return res.rows.map(mapPart);
  }

  public async logUploadFailure(
    failure: MediaUploadFailureRecord,
  ): Promise<MediaUploadFailureRecord> {
    const res = await this.db.query<FailureRow>(
      `INSERT INTO media_upload_failures (
        failure_id, request_id, upload_id, actor_user_id, installation_id,
        media_category, client_entity_id, idempotency_key, farm_id,
        reason_code, message, retain_local_copy, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE, $12)
      RETURNING *`,
      [
        failure.failureId,
        failure.requestId,
        failure.uploadId,
        failure.actorUserId,
        failure.installationId,
        failure.mediaCategory,
        failure.clientEntityId,
        failure.idempotencyKey,
        failure.farmId,
        failure.reasonCode,
        failure.message,
        failure.createdAt,
      ],
    );
    return mapFailure(res.rows[0]);
  }

  public async listUploadFailures(
    limit = 100,
  ): Promise<MediaUploadFailureRecord[]> {
    const safeLimit = Math.min(500, Math.max(1, Math.trunc(limit)));
    const res = await this.db.query<FailureRow>(
      `SELECT * FROM media_upload_failures
       ORDER BY created_at DESC
       LIMIT $1`,
      [safeLimit],
    );
    return res.rows.map(mapFailure);
  }
}
