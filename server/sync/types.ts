/**
 * Phase B7 Sync DTOs & operation matrix matching the actual Android client
 * implementation (commit 30dac24a19f7a7bcfb3ca2135088b8e5f3792a0f).
 */

export const SYNC_SCHEMA_VERSION = 1;

export const PUSH_ENTITY_TYPES = [
  'FARM',
  'FARM_BOUNDARY',
  'AFFECTED_AREA',
  'VISIT',
  'VISIT_SYMPTOM',
  'REVIEW_REQUEST_RESPONSE',
  'TREATMENT',
  'TREATMENT_FOLLOWUP',
] as const;
export type PushEntityType = (typeof PUSH_ENTITY_TYPES)[number];

export const PUSH_OPERATIONS = [
  'CREATE_FARM',
  'UPDATE_FARM',
  'CREATE_FARM_BOUNDARY',
  'CREATE_AFFECTED_AREA',
  'CREATE_VISIT',
  'UPDATE_VISIT',
  'CREATE_VISIT_SYMPTOM',
  'SUBMIT_REVIEW_REQUEST_RESPONSE',
  'CREATE_TREATMENT',
  'UPDATE_TREATMENT',
  'CREATE_TREATMENT_FOLLOWUP',
] as const;
export type PushOperation = (typeof PUSH_OPERATIONS)[number];

export const MEDIA_ONLY_OPERATIONS = [
  'UPLOAD_VISIT_PHOTO',
  'UPLOAD_REQUEST_ATTACHMENT',
  'UPLOAD_FOLLOWUP_PHOTO',
] as const;

export const ALLOWED_ENTITY_OPERATIONS: Record<
  PushEntityType,
  readonly PushOperation[]
> = {
  FARM: ['CREATE_FARM', 'UPDATE_FARM'],
  FARM_BOUNDARY: ['CREATE_FARM_BOUNDARY'],
  AFFECTED_AREA: ['CREATE_AFFECTED_AREA'],
  VISIT: ['CREATE_VISIT', 'UPDATE_VISIT'],
  VISIT_SYMPTOM: ['CREATE_VISIT_SYMPTOM'],
  REVIEW_REQUEST_RESPONSE: ['SUBMIT_REVIEW_REQUEST_RESPONSE'],
  TREATMENT: ['CREATE_TREATMENT', 'UPDATE_TREATMENT'],
  TREATMENT_FOLLOWUP: ['CREATE_TREATMENT_FOLLOWUP'],
};

/**
 * Exact Android SyncPushEnvelope (SyncApiClient.kt) plus optional versioning fields.
 * Note: payloadJson is a JSON-encoded STRING (double-serialized on wire).
 */
export interface SyncPushEnvelope {
  queueId: string;
  operationId?: string;
  entityType: string;
  entityId: string;
  operation: string;
  installationId: string;
  payloadJson: string;
  sentAtEpochMs: number;
  expectedVersion?: number;
  schemaVersion?: number;
}

export interface SyncPushResponseDto {
  accepted: true;
  remoteRef: string;
  message: string;
  operationId: string;
  queueId: string;
  replayed: boolean;
  version: number | null;
  serverTimeEpochMs: number;
  duplicateCandidates?: Array<{
    farmId: string;
    shortCode: string;
    farmNameOrCode: string;
    distanceMeters: number | null;
    matchScore: number;
    autoMerged: false;
  }>;
}

export interface SyncBatchItemResult {
  queueId: string;
  operationId: string;
  entityType: string;
  entityId: string;
  operation: string;
  status: 'ACCEPTED' | 'REPLAYED' | 'REJECTED' | 'CONFLICT';
  httpStatus: number;
  accepted: boolean;
  remoteRef?: string | null;
  version?: number | null;
  message: string;
  errorCode?: string;
}

export interface SyncOperationRecord {
  operationId: string;
  queueId: string;
  idempotencyKey: string;
  actorUserId: string;
  installationId: string | null;
  entityType: PushEntityType;
  operationName: PushOperation;
  entityId: string;
  payloadSha256: string;
  schemaVersion: number;
  clientSentAt: string | null;
  status: 'ACCEPTED' | 'REJECTED' | 'CONFLICT';
  httpStatus: number;
  remoteRef: string | null;
  entityVersion: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  serverReceivedAt: string;
}

export interface SyncEntityVersionRecord {
  entityType: string;
  entityId: string;
  farmId: string;
  version: number;
  lastModifiedAt: string;
  lastModifiedBy: string;
}

export type PullChangeEntityType =
  | 'DIAGNOSIS'
  | 'EXPERT_REVIEW'
  | 'REVIEW_REQUEST'
  | 'TOMBSTONE';

export interface SyncChangeFeedEntry {
  changeSeq: number;
  entityType: PullChangeEntityType;
  entityId: string;
  farmId: string;
  visitId: string | null;
  operation: 'UPSERT' | 'DELETE';
  version: number;
  payload: Record<string, unknown>;
  changedAt: string;
}

export interface SyncTombstoneRecord {
  tombstoneId: string;
  entityType: string;
  entityId: string;
  farmId: string;
  deletedByUserId: string;
  reason: string | null;
  changeSeq: number;
  deletedAt: string;
}

export interface SyncPullCheckpointRecord {
  actorUserId: string;
  installationId: string;
  lastChangeSeq: number;
  lastCursor: string | null;
  lastPullAt: string;
}

export interface ReviewRequestResponseHistoryRecord {
  responseId: string;
  requestId: string;
  farmId: string;
  visitId: string;
  respondedByUserId: string;
  responseText: string;
  clientRespondedAt: string | null;
  serverReceivedAt: string;
  operationId: string;
}

export interface TreatmentRecord {
  treatmentId: string;
  farmId: string;
  visitId: string | null;
  diagnosisId: string | null;
  treatmentType: string;
  status: string;
  source: string;
  productName: string | null;
  activeIngredient: string | null;
  dosage: number | null;
  dosageUnit: string | null;
  applicationMethod: string | null;
  waterVolumeLiters: number | null;
  targetAreaDescription: string | null;
  appliedByName: string | null;
  costSdg: number | null;
  weatherCondition: string | null;
  plannedAt: string | null;
  appliedAt: string | null;
  notes: string | null;
  version: number;
  installationId: string | null;
  createdByUserId: string;
  updatedByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface TreatmentFollowUpRecord {
  followUpId: string;
  farmId: string;
  treatmentId: string;
  followedUpAt: string;
  outcome: string;
  symptomStatusAfter: string | null;
  symptomSeverityAfter: string | null;
  observations: string | null;
  sideEffectsObserved: string | null;
  nextFollowUpDueAt: string | null;
  recordedByName: string | null;
  installationId: string | null;
  createdByUserId: string;
  createdAt: string;
}

export interface SyncConflictRecord {
  conflictId: string;
  operationId: string;
  queueId: string;
  actorUserId: string;
  entityType: string;
  entityId: string;
  conflictType: string;
  reason: string;
  clientPayloadSha256: string;
  serverVersion: number | null;
  resolutionStatus:
    | 'OPEN'
    | 'RESOLVED_SERVER'
    | 'RESOLVED_CLIENT'
    | 'DISMISSED';
  createdAt: string;
}

/**
 * Android-compatible ServerPullResponseDto extended with deterministic cursor pagination
 * and tombstones (all existing Android fields retained verbatim).
 */
export interface ServerPullResponseDto {
  schemaVersion: number;
  serverTimeEpochMs: number;
  version: number;
  cursor: string;
  nextCursor: string | null;
  hasMore: boolean;
  diagnoses: Array<Record<string, unknown>>;
  expertReviews: Array<Record<string, unknown>>;
  reviewRequests: Array<Record<string, unknown>>;
  tombstones: Array<{
    entityType: string;
    entityId: string;
    farmId: string;
    deletedAtEpochMs: number;
    changeSeq: number;
    reason: string | null;
  }>;
}
