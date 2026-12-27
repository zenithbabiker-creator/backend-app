import type { MediaListFilter, MediaStore } from './repository.ts';
import {
  DEFAULT_MEDIA_CATEGORIES,
  type MediaCategoryRule,
  type MediaObjectRecord,
  type MediaUploadFailureRecord,
  type MediaUploadPartRecord,
  type MediaUploadSessionRecord,
} from './types.ts';

/**
 * Deterministic in-memory MediaStore test double mirroring PostgreSQL constraints.
 * NOT a substitute for live PostgreSQL execution.
 */
export class InMemoryMediaStore implements MediaStore {
  private readonly categories = new Map<string, MediaCategoryRule>();
  private readonly mediaObjects = new Map<string, MediaObjectRecord>();
  private readonly sessions = new Map<string, MediaUploadSessionRecord>();
  private readonly parts = new Map<string, Map<number, MediaUploadPartRecord>>();
  private readonly failures: MediaUploadFailureRecord[] = [];

  constructor(extraCategories?: MediaCategoryRule[]) {
    for (const cat of DEFAULT_MEDIA_CATEGORIES) {
      this.categories.set(cat.categoryCode, structuredClone(cat));
    }
    for (const cat of extraCategories ?? []) {
      this.categories.set(cat.categoryCode.toUpperCase(), {
        ...structuredClone(cat),
        categoryCode: cat.categoryCode.toUpperCase(),
      });
    }
  }

  public async getCategory(
    categoryCode: string,
  ): Promise<MediaCategoryRule | null> {
    const found = this.categories.get(categoryCode.toUpperCase());
    if (!found || !found.isActive) return null;
    return structuredClone(found);
  }

  public async listCategories(): Promise<MediaCategoryRule[]> {
    return [...this.categories.values()]
      .filter((c) => c.isActive)
      .sort((a, b) => a.categoryCode.localeCompare(b.categoryCode))
      .map((c) => structuredClone(c));
  }

  public async createMediaObject(
    record: MediaObjectRecord,
  ): Promise<MediaObjectRecord> {
    if (this.mediaObjects.has(record.mediaId)) {
      throw new Error(`DUPLICATE_MEDIA_ID:${record.mediaId}`);
    }
    const copy = structuredClone(record);
    this.mediaObjects.set(copy.mediaId, copy);
    return structuredClone(copy);
  }

  public async getMediaObjectById(
    mediaId: string,
  ): Promise<MediaObjectRecord | null> {
    const found = this.mediaObjects.get(mediaId);
    return found ? structuredClone(found) : null;
  }

  public async getMediaByIdempotencyKey(
    uploadedByUserId: string,
    idempotencyKey: string,
  ): Promise<MediaObjectRecord | null> {
    for (const m of this.mediaObjects.values()) {
      if (
        m.uploadedByUserId === uploadedByUserId &&
        m.idempotencyKey === idempotencyKey
      ) {
        return structuredClone(m);
      }
    }
    return null;
  }

  public async getMediaByClientEntityAndHash(
    uploadedByUserId: string,
    clientEntityId: string,
    contentSha256: string,
  ): Promise<MediaObjectRecord | null> {
    for (const m of this.mediaObjects.values()) {
      if (
        m.uploadedByUserId === uploadedByUserId &&
        m.clientEntityId === clientEntityId &&
        m.contentSha256 === contentSha256
      ) {
        return structuredClone(m);
      }
    }
    return null;
  }

  public async listMediaObjects(
    filter: MediaListFilter,
  ): Promise<MediaObjectRecord[]> {
    return [...this.mediaObjects.values()]
      .filter((m) => {
        if (filter.farmId && m.farmId !== filter.farmId) return false;
        if (filter.visitId && m.visitId !== filter.visitId) return false;
        if (filter.treatmentId && m.treatmentId !== filter.treatmentId) return false;
        if (filter.followUpId && m.followUpId !== filter.followUpId) return false;
        if (filter.requestId && m.requestId !== filter.requestId) return false;
        if (filter.mediaCategory && m.mediaCategory !== filter.mediaCategory) {
          return false;
        }
        return true;
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
      .map((m) => structuredClone(m));
  }

  public async createUploadSession(
    session: MediaUploadSessionRecord,
  ): Promise<MediaUploadSessionRecord> {
    const copy = structuredClone(session);
    this.sessions.set(copy.uploadId, copy);
    return structuredClone(copy);
  }

  public async getUploadSessionById(
    uploadId: string,
  ): Promise<MediaUploadSessionRecord | null> {
    const found = this.sessions.get(uploadId);
    return found ? structuredClone(found) : null;
  }

  public async updateUploadSession(
    session: MediaUploadSessionRecord,
  ): Promise<MediaUploadSessionRecord> {
    const copy = structuredClone(session);
    this.sessions.set(copy.uploadId, copy);
    return structuredClone(copy);
  }

  public async upsertUploadPart(
    part: MediaUploadPartRecord,
  ): Promise<MediaUploadPartRecord> {
    let map = this.parts.get(part.uploadId);
    if (!map) {
      map = new Map();
      this.parts.set(part.uploadId, map);
    }
    const copy = structuredClone(part);
    map.set(copy.partNumber, copy);
    return structuredClone(copy);
  }

  public async listUploadParts(
    uploadId: string,
  ): Promise<MediaUploadPartRecord[]> {
    const map = this.parts.get(uploadId);
    if (!map) return [];
    return [...map.values()]
      .sort((a, b) => a.partNumber - b.partNumber)
      .map((p) => structuredClone(p));
  }

  public async logUploadFailure(
    failure: MediaUploadFailureRecord,
  ): Promise<MediaUploadFailureRecord> {
    const copy = structuredClone(failure);
    this.failures.unshift(copy);
    return structuredClone(copy);
  }

  public async listUploadFailures(
    limit = 100,
  ): Promise<MediaUploadFailureRecord[]> {
    const safeLimit = Math.min(500, Math.max(1, Math.trunc(limit)));
    return this.failures.slice(0, safeLimit).map((f) => structuredClone(f));
  }
}
