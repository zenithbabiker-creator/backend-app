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

export interface SyncStore {
  recordOperation(record: SyncOperationRecord): Promise<SyncOperationRecord>;
  getOperationByActorAndIdemKey(
    actorUserId: string,
    idempotencyKey: string,
  ): Promise<SyncOperationRecord | null>;
  listOperations(limit?: number): Promise<SyncOperationRecord[]>;

  getEntityVersion(
    entityType: string,
    entityId: string,
  ): Promise<SyncEntityVersionRecord | null>;
  upsertEntityVersion(
    record: SyncEntityVersionRecord,
  ): Promise<SyncEntityVersionRecord>;

  appendChangeFeed(entry: {
    entityType: PullChangeEntityType;
    entityId: string;
    farmId: string;
    visitId: string | null;
    operation: 'UPSERT' | 'DELETE';
    version: number;
    payload: Record<string, unknown>;
    changedAt: string;
  }): Promise<SyncChangeFeedEntry>;
  listChangesSince(params: {
    afterSeq: number;
    sinceIso?: string;
    authorizedFarmIds: Set<string>;
    includeAllFarms: boolean;
    limit: number;
  }): Promise<{ entries: SyncChangeFeedEntry[]; hasMore: boolean }>;
  getLatestChangeSeq(): Promise<number>;

  createTombstone(record: SyncTombstoneRecord): Promise<SyncTombstoneRecord>;
  listTombstonesByFarm(farmId: string): Promise<SyncTombstoneRecord[]>;

  upsertCheckpoint(
    checkpoint: SyncPullCheckpointRecord,
  ): Promise<SyncPullCheckpointRecord>;
  getCheckpoint(
    actorUserId: string,
    installationId: string,
  ): Promise<SyncPullCheckpointRecord | null>;

  appendReviewRequestResponse(
    record: ReviewRequestResponseHistoryRecord,
  ): Promise<ReviewRequestResponseHistoryRecord>;
  listReviewRequestResponses(
    requestId: string,
  ): Promise<ReviewRequestResponseHistoryRecord[]>;

  createTreatment(record: TreatmentRecord): Promise<TreatmentRecord>;
  getTreatmentById(treatmentId: string): Promise<TreatmentRecord | null>;
  updateTreatment(record: TreatmentRecord): Promise<TreatmentRecord>;

  createTreatmentFollowUp(
    record: TreatmentFollowUpRecord,
  ): Promise<TreatmentFollowUpRecord>;
  getTreatmentFollowUpById(
    followUpId: string,
  ): Promise<TreatmentFollowUpRecord | null>;

  recordConflict(record: SyncConflictRecord): Promise<SyncConflictRecord>;
  listConflicts(limit?: number): Promise<SyncConflictRecord[]>;
}
