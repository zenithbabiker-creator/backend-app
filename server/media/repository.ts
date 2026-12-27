import type {
  MediaCategoryRule,
  MediaObjectRecord,
  MediaUploadFailureRecord,
  MediaUploadPartRecord,
  MediaUploadSessionRecord,
} from './types.ts';

export interface MediaListFilter {
  farmId?: string;
  visitId?: string;
  treatmentId?: string;
  followUpId?: string;
  requestId?: string;
  mediaCategory?: string;
}

export interface MediaStore {
  getCategory(categoryCode: string): Promise<MediaCategoryRule | null>;
  listCategories(): Promise<MediaCategoryRule[]>;

  createMediaObject(record: MediaObjectRecord): Promise<MediaObjectRecord>;
  getMediaObjectById(mediaId: string): Promise<MediaObjectRecord | null>;
  getMediaByIdempotencyKey(
    uploadedByUserId: string,
    idempotencyKey: string,
  ): Promise<MediaObjectRecord | null>;
  getMediaByClientEntityAndHash(
    uploadedByUserId: string,
    clientEntityId: string,
    contentSha256: string,
  ): Promise<MediaObjectRecord | null>;
  listMediaObjects(filter: MediaListFilter): Promise<MediaObjectRecord[]>;

  createUploadSession(
    session: MediaUploadSessionRecord,
  ): Promise<MediaUploadSessionRecord>;
  getUploadSessionById(
    uploadId: string,
  ): Promise<MediaUploadSessionRecord | null>;
  updateUploadSession(
    session: MediaUploadSessionRecord,
  ): Promise<MediaUploadSessionRecord>;

  upsertUploadPart(part: MediaUploadPartRecord): Promise<MediaUploadPartRecord>;
  listUploadParts(uploadId: string): Promise<MediaUploadPartRecord[]>;

  logUploadFailure(
    failure: MediaUploadFailureRecord,
  ): Promise<MediaUploadFailureRecord>;
  listUploadFailures(limit?: number): Promise<MediaUploadFailureRecord[]>;
}
