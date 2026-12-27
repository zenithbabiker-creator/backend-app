import type { LocationQuality } from '../domain/enums.ts';

export const PHOTO_SLOT_TYPES = [
  'FIELD_OVERVIEW',
  'WHOLE_PLANT',
  'LEAF',
  'STEM',
  'TUBER',
  'ADDITIONAL_DETAIL',
] as const;
export type PhotoSlotType = (typeof PHOTO_SLOT_TYPES)[number];

export interface MediaCategoryRule {
  categoryCode: string;
  displayName: string;
  allowedMimeTypes: readonly string[];
  maxFileSizeBytes: number;
  requiresVisit: boolean;
  requiresReviewRequest: boolean;
  requiresFollowUp: boolean;
  isActive: boolean;
}

export const DEFAULT_MEDIA_CATEGORIES: readonly MediaCategoryRule[] = [
  {
    categoryCode: 'VISIT_PHOTO',
    displayName: 'Visit Field Photo',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxFileSizeBytes: 10 * 1024 * 1024, // 10 MB
    requiresVisit: true,
    requiresReviewRequest: false,
    requiresFollowUp: false,
    isActive: true,
  },
  {
    categoryCode: 'REQUEST_ATTACHMENT',
    displayName: 'Expert Review Request Attachment',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
    maxFileSizeBytes: 20 * 1024 * 1024, // 20 MB
    requiresVisit: false,
    requiresReviewRequest: true,
    requiresFollowUp: false,
    isActive: true,
  },
  {
    categoryCode: 'FOLLOWUP_PHOTO',
    displayName: 'Treatment Follow-up Photo',
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
    maxFileSizeBytes: 10 * 1024 * 1024, // 10 MB
    requiresVisit: false,
    requiresReviewRequest: false,
    requiresFollowUp: true,
    isActive: true,
  },
] as const;

export type MediaObjectStatus = 'ACTIVE' | 'QUARANTINED' | 'ARCHIVED';
export type UploadSessionStatus =
  | 'INITIATED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'FAILED'
  | 'ABORTED'
  | 'EXPIRED';

export interface MediaConfig {
  bucketName: string;
  maxImageBytes: number;
  maxDocumentBytes: number;
  maxPartBytes: number;
  uploadSessionTtlSeconds: number;
  /** Optional custom/future media category overrides. */
  extraCategories?: MediaCategoryRule[];
  now: () => Date;
}

export function loadMediaConfig(overrides?: Partial<MediaConfig>): MediaConfig {
  const parseEnvInt = (key: string, fallback: number): number => {
    const raw = process.env[key];
    if (!raw) return fallback;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };

  return {
    bucketName:
      overrides?.bucketName ?? process.env.S3_BUCKET?.trim() ?? 'agritech-media',
    maxImageBytes:
      overrides?.maxImageBytes ??
      parseEnvInt('MAX_MEDIA_IMAGE_BYTES', 10 * 1024 * 1024),
    maxDocumentBytes:
      overrides?.maxDocumentBytes ??
      parseEnvInt('MAX_MEDIA_DOCUMENT_BYTES', 20 * 1024 * 1024),
    maxPartBytes:
      overrides?.maxPartBytes ??
      parseEnvInt('MAX_MEDIA_PART_BYTES', 5 * 1024 * 1024),
    uploadSessionTtlSeconds:
      overrides?.uploadSessionTtlSeconds ??
      parseEnvInt('MEDIA_UPLOAD_SESSION_TTL_SECONDS', 3600 * 24),
    extraCategories: overrides?.extraCategories,
    now: overrides?.now ?? (() => new Date()),
  };
}

export interface MediaObjectRecord {
  mediaId: string;
  clientEntityId: string | null;
  mediaCategory: string;
  storageRef: string;

  farmId: string;
  visitId: string | null;
  treatmentId: string | null;
  followUpId: string | null;
  requestId: string | null;
  photoSlotType: PhotoSlotType | null;

  capturedAt: string | null;
  latitude: number | null;
  longitude: number | null;
  gpsAccuracyMeters: number | null;
  locationQuality: LocationQuality | null;
  notes: string | null;

  uploadedByUserId: string;
  installationId: string | null;

  declaredMimeType: string;
  detectedMimeType: string;
  fileSizeBytes: number;
  originalFileSizeBytes: number | null;
  contentSha256: string;
  originalSha256: string | null;
  isCompressed: boolean;

  storageProvider: string;
  bucketName: string;
  objectKey: string;
  etag: string | null;

  idempotencyKey: string | null;
  status: MediaObjectStatus;
  createdAt: string;
  serverReceivedAt: string;
}

/**
 * Public-safe media projection. NEVER exposes bucket names, object keys,
 * internal storage endpoints, or credentials.
 */
export interface PublicMediaDto {
  mediaId: string;
  clientEntityId: string | null;
  mediaCategory: string;
  storageRef: string;
  downloadPath: string;
  farmId: string;
  visitId: string | null;
  treatmentId: string | null;
  followUpId: string | null;
  requestId: string | null;
  photoSlotType: PhotoSlotType | null;
  capturedAt: string | null;
  latitude: number | null;
  longitude: number | null;
  gpsAccuracyMeters: number | null;
  locationQuality: LocationQuality | null;
  notes: string | null;
  uploadedByUserId: string;
  installationId: string | null;
  mimeType: string;
  fileSizeBytes: number;
  originalFileSizeBytes: number | null;
  contentSha256: string;
  originalSha256: string | null;
  isCompressed: boolean;
  status: MediaObjectStatus;
  createdAt: string;
  serverReceivedAt: string;
}

export function toPublicMediaDto(record: MediaObjectRecord): PublicMediaDto {
  return {
    mediaId: record.mediaId,
    clientEntityId: record.clientEntityId,
    mediaCategory: record.mediaCategory,
    storageRef: record.storageRef,
    downloadPath: `/api/v1/media/${record.mediaId}/download`,
    farmId: record.farmId,
    visitId: record.visitId,
    treatmentId: record.treatmentId,
    followUpId: record.followUpId,
    requestId: record.requestId,
    photoSlotType: record.photoSlotType,
    capturedAt: record.capturedAt,
    latitude: record.latitude,
    longitude: record.longitude,
    gpsAccuracyMeters: record.gpsAccuracyMeters,
    locationQuality: record.locationQuality,
    notes: record.notes,
    uploadedByUserId: record.uploadedByUserId,
    installationId: record.installationId,
    mimeType: record.detectedMimeType,
    fileSizeBytes: record.fileSizeBytes,
    originalFileSizeBytes: record.originalFileSizeBytes,
    contentSha256: record.contentSha256,
    originalSha256: record.originalSha256,
    isCompressed: record.isCompressed,
    status: record.status,
    createdAt: record.createdAt,
    serverReceivedAt: record.serverReceivedAt,
  };
}

export interface MediaUploadSessionRecord {
  uploadId: string;
  mediaId: string;
  clientEntityId: string | null;
  mediaCategory: string;
  farmId: string;
  visitId: string | null;
  treatmentId: string | null;
  followUpId: string | null;
  requestId: string | null;
  photoSlotType: PhotoSlotType | null;
  capturedAt: string | null;
  latitude: number | null;
  longitude: number | null;
  gpsAccuracyMeters: number | null;
  locationQuality: LocationQuality | null;
  notes: string | null;
  uploadedByUserId: string;
  installationId: string | null;
  expectedMimeType: string;
  expectedSizeBytes: number;
  originalFileSizeBytes: number | null;
  expectedContentSha256: string;
  originalSha256: string | null;
  idempotencyKey: string | null;
  bucketName: string;
  objectKey: string;
  s3UploadId: string | null;
  bytesReceived: number;
  status: UploadSessionStatus;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  completedAt: string | null;
}

export interface MediaUploadPartRecord {
  uploadId: string;
  partNumber: number;
  byteLength: number;
  partSha256: string;
  partEtag: string;
  uploadedAt: string;
}

export interface MediaUploadFailureRecord {
  failureId: string;
  requestId: string | null;
  uploadId: string | null;
  actorUserId: string | null;
  installationId: string | null;
  mediaCategory: string | null;
  clientEntityId: string | null;
  idempotencyKey: string | null;
  farmId: string | null;
  reasonCode: string;
  message: string;
  /** Invariant: server NEVER instructs client to delete local copies on failure. */
  retainLocalCopy: true;
  createdAt: string;
}

export interface MediaMetadataInput {
  mediaCategory: string;
  clientEntityId?: string | null;
  farmId: string;
  visitId?: string | null;
  treatmentId?: string | null;
  followUpId?: string | null;
  requestId?: string | null;
  photoSlotType?: PhotoSlotType | null;
  capturedAt?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  gpsAccuracyMeters?: number | null;
  locationQuality?: LocationQuality | null;
  notes?: string | null;
  declaredMimeType: string;
  contentSha256: string;
  originalSha256?: string | null;
  originalFileSizeBytes?: number | null;
  idempotencyKey?: string | null;
  installationId?: string | null;
}

export interface InitiateResumableUploadInput extends MediaMetadataInput {
  expectedSizeBytes: number;
}

export interface PublicUploadSessionDto {
  uploadId: string;
  mediaId: string;
  mediaCategory: string;
  status: UploadSessionStatus;
  expectedMimeType: string;
  expectedSizeBytes: number;
  bytesReceived: number;
  expectedContentSha256: string;
  originalSha256: string | null;
  uploadedParts: Array<{
    partNumber: number;
    byteLength: number;
    partSha256: string;
    uploadedAt: string;
  }>;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  failureReason: string | null;
  retainLocalCopy: true;
}
