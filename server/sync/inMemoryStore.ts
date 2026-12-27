import type { SyncStore } from './repository.ts';
import type {
  PullChangeEntityType,
  ReviewRequestResponseHistoryRecord,
  SyncChangeFeedEntry,
  SyncConflictRecord,
  SyncEntityVersionRecord,
  SyncOperationRecord,
  SyncPullCheckpointRecord,
  SyncTombstoneRecord,
  TreatmentFollowUpRecord,
  TreatmentRecord,
} from './types.ts';

/**
 * Deterministic in-memory SyncStore matching PostgreSQL Phase B7 constraints.
 * NOT a substitute for live PostgreSQL execution.
 */
export class InMemorySyncStore implements SyncStore {
  private readonly operations: SyncOperationRecord[] = [];
  private readonly opByActorIdem = new Map<string, SyncOperationRecord>();
  private readonly versions = new Map<string, SyncEntityVersionRecord>();
  private readonly changeFeed: SyncChangeFeedEntry[] = [];
  private nextSeq = 1;
  private readonly tombstones: SyncTombstoneRecord[] = [];
  private readonly checkpoints = new Map<string, SyncPullCheckpointRecord>();
  private readonly responseHistory: ReviewRequestResponseHistoryRecord[] = [];
  private readonly treatments = new Map<string, TreatmentRecord>();
  private readonly followUps = new Map<string, TreatmentFollowUpRecord>();
  private readonly conflicts: SyncConflictRecord[] = [];

  private actorIdemKey(actorUserId: string, key: string): string {
    return `${actorUserId}::${key}`;
  }

  private entityKey(entityType: string, entityId: string): string {
    return `${entityType}::${entityId}`;
  }

  private checkpointKey(actorUserId: string, installationId: string): string {
    return `${actorUserId}::${installationId}`;
  }

  public async recordOperation(
    record: SyncOperationRecord,
  ): Promise<SyncOperationRecord> {
    const copy = structuredClone(record);
    this.operations.unshift(copy);
    if (copy.status === 'ACCEPTED') {
      this.opByActorIdem.set(
        this.actorIdemKey(copy.actorUserId, copy.idempotencyKey),
        copy,
      );
    }
    return structuredClone(copy);
  }

  public async getOperationByActorAndIdemKey(
    actorUserId: string,
    idempotencyKey: string,
  ): Promise<SyncOperationRecord | null> {
    const found = this.opByActorIdem.get(
      this.actorIdemKey(actorUserId, idempotencyKey),
    );
    return found ? structuredClone(found) : null;
  }

  public async listOperations(limit = 100): Promise<SyncOperationRecord[]> {
    return this.operations
      .slice(0, Math.min(500, Math.max(1, limit)))
      .map((o) => structuredClone(o));
  }

  public async getEntityVersion(
    entityType: string,
    entityId: string,
  ): Promise<SyncEntityVersionRecord | null> {
    const found = this.versions.get(this.entityKey(entityType, entityId));
    return found ? structuredClone(found) : null;
  }

  public async upsertEntityVersion(
    record: SyncEntityVersionRecord,
  ): Promise<SyncEntityVersionRecord> {
    const copy = structuredClone(record);
    this.versions.set(this.entityKey(copy.entityType, copy.entityId), copy);
    return structuredClone(copy);
  }

  public async appendChangeFeed(entry: {
    entityType: PullChangeEntityType;
    entityId: string;
    farmId: string;
    visitId: string | null;
    operation: 'UPSERT' | 'DELETE';
    version: number;
    payload: Record<string, unknown>;
    changedAt: string;
  }): Promise<SyncChangeFeedEntry> {
    const saved: SyncChangeFeedEntry = {
      changeSeq: this.nextSeq++,
      ...structuredClone(entry),
    };
    this.changeFeed.push(saved);
    return structuredClone(saved);
  }

  public async listChangesSince(params: {
    afterSeq: number;
    sinceIso?: string;
    authorizedFarmIds: Set<string>;
    includeAllFarms: boolean;
    limit: number;
  }): Promise<{ entries: SyncChangeFeedEntry[]; hasMore: boolean }> {
    const safeLimit = Math.min(200, Math.max(1, params.limit));
    const sinceMs = params.sinceIso ? Date.parse(params.sinceIso) : null;

    const matching = this.changeFeed.filter((entry) => {
      if (
        !params.includeAllFarms &&
        !params.authorizedFarmIds.has(entry.farmId)
      ) {
        return false;
      }
      if (params.afterSeq > 0) {
        return entry.changeSeq > params.afterSeq;
      }
      if (sinceMs !== null && Number.isFinite(sinceMs)) {
        // Inclusive >= to eliminate timestamp-boundary skip hazards
        return Date.parse(entry.changedAt) >= sinceMs;
      }
      return true;
    });

    const sliced = matching.slice(0, safeLimit + 1);
    const hasMore = sliced.length > safeLimit;
    return {
      entries: sliced.slice(0, safeLimit).map((e) => structuredClone(e)),
      hasMore,
    };
  }

  public async getLatestChangeSeq(): Promise<number> {
    return this.nextSeq - 1;
  }

  public async createTombstone(
    record: SyncTombstoneRecord,
  ): Promise<SyncTombstoneRecord> {
    const copy = structuredClone(record);
    this.tombstones.unshift(copy);
    return structuredClone(copy);
  }

  public async listTombstonesByFarm(
    farmId: string,
  ): Promise<SyncTombstoneRecord[]> {
    return this.tombstones
      .filter((t) => t.farmId === farmId)
      .map((t) => structuredClone(t));
  }

  public async upsertCheckpoint(
    checkpoint: SyncPullCheckpointRecord,
  ): Promise<SyncPullCheckpointRecord> {
    const copy = structuredClone(checkpoint);
    this.checkpoints.set(
      this.checkpointKey(copy.actorUserId, copy.installationId),
      copy,
    );
    return structuredClone(copy);
  }

  public async getCheckpoint(
    actorUserId: string,
    installationId: string,
  ): Promise<SyncPullCheckpointRecord | null> {
    const found = this.checkpoints.get(
      this.checkpointKey(actorUserId, installationId),
    );
    return found ? structuredClone(found) : null;
  }

  public async appendReviewRequestResponse(
    record: ReviewRequestResponseHistoryRecord,
  ): Promise<ReviewRequestResponseHistoryRecord> {
    const copy = structuredClone(record);
    this.responseHistory.unshift(copy);
    return structuredClone(copy);
  }

  public async listReviewRequestResponses(
    requestId: string,
  ): Promise<ReviewRequestResponseHistoryRecord[]> {
    return this.responseHistory
      .filter((r) => r.requestId === requestId)
      .map((r) => structuredClone(r));
  }

  public async createTreatment(
    record: TreatmentRecord,
  ): Promise<TreatmentRecord> {
    if (this.treatments.has(record.treatmentId)) {
      throw new Error(`DUPLICATE_TREATMENT:${record.treatmentId}`);
    }
    const copy = structuredClone(record);
    this.treatments.set(copy.treatmentId, copy);
    return structuredClone(copy);
  }

  public async getTreatmentById(
    treatmentId: string,
  ): Promise<TreatmentRecord | null> {
    const found = this.treatments.get(treatmentId);
    return found ? structuredClone(found) : null;
  }

  public async updateTreatment(
    record: TreatmentRecord,
  ): Promise<TreatmentRecord> {
    const copy = structuredClone(record);
    this.treatments.set(copy.treatmentId, copy);
    return structuredClone(copy);
  }

  public async createTreatmentFollowUp(
    record: TreatmentFollowUpRecord,
  ): Promise<TreatmentFollowUpRecord> {
    if (this.followUps.has(record.followUpId)) {
      throw new Error(`DUPLICATE_FOLLOWUP:${record.followUpId}`);
    }
    const copy = structuredClone(record);
    this.followUps.set(copy.followUpId, copy);
    return structuredClone(copy);
  }

  public async getTreatmentFollowUpById(
    followUpId: string,
  ): Promise<TreatmentFollowUpRecord | null> {
    const found = this.followUps.get(followUpId);
    return found ? structuredClone(found) : null;
  }

  public async recordConflict(
    record: SyncConflictRecord,
  ): Promise<SyncConflictRecord> {
    const copy = structuredClone(record);
    this.conflicts.unshift(copy);
    return structuredClone(copy);
  }

  public async listConflicts(limit = 100): Promise<SyncConflictRecord[]> {
    return this.conflicts
      .slice(0, Math.min(500, Math.max(1, limit)))
      .map((c) => structuredClone(c));
  }
}
