import type {
  AffectedAreaRecord,
  DuplicateFarmCandidate,
  DuplicateSearchInput,
  FarmBoundaryRecord,
  FarmRecord,
  VisitRecord,
  VisitReviewStatusEventRecord,
  VisitSymptomRecord,
} from './types.ts';

export interface SqlQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

/**
 * Minimal parameterized PostgreSQL executor contract compatible with pg.Pool / pg.PoolClient
 * without tying domain code to a concrete driver package.
 */
export interface SqlExecutor {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<SqlQueryResult<T>>;
  withTransaction?<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

/**
 * Phase B4 domain persistence contract.
 * All methods are async so PostgreSQL/PostGIS and test doubles share the exact same interface.
 */
export interface DomainStore {
  createFarm(farm: FarmRecord): Promise<FarmRecord>;
  getFarmById(farmId: string): Promise<FarmRecord | null>;
  updateFarm(farm: FarmRecord): Promise<FarmRecord>;
  listFarms(): Promise<FarmRecord[]>;
  findDuplicateFarmCandidates(
    input: DuplicateSearchInput,
  ): Promise<DuplicateFarmCandidate[]>;

  createBoundaryVersion(
    boundary: Omit<FarmBoundaryRecord, 'versionNumber' | 'warnings'>,
  ): Promise<FarmBoundaryRecord>;
  listBoundaryVersions(farmId: string): Promise<FarmBoundaryRecord[]>;
  getCurrentBoundary(farmId: string): Promise<FarmBoundaryRecord | null>;

  createVisit(visit: VisitRecord): Promise<VisitRecord>;
  getVisitById(visitId: string): Promise<VisitRecord | null>;
  getVisitByIdempotencyKey(
    recordedByUserId: string,
    idempotencyKey: string,
  ): Promise<VisitRecord | null>;
  listVisitsByFarm(farmId: string): Promise<VisitRecord[]>;

  appendVisitReviewStatusEvent(
    event: VisitReviewStatusEventRecord,
  ): Promise<VisitReviewStatusEventRecord>;
  listVisitReviewStatusEvents(
    visitId: string,
  ): Promise<VisitReviewStatusEventRecord[]>;

  createSymptom(symptom: VisitSymptomRecord): Promise<VisitSymptomRecord>;
  getSymptomById(symptomId: string): Promise<VisitSymptomRecord | null>;
  listSymptomsByVisit(visitId: string): Promise<VisitSymptomRecord[]>;

  createAffectedArea(
    area: Omit<AffectedAreaRecord, 'warnings'>,
  ): Promise<AffectedAreaRecord>;
  getAffectedAreaById(areaId: string): Promise<AffectedAreaRecord | null>;
  listAffectedAreasByVisit(visitId: string): Promise<AffectedAreaRecord[]>;
  listAffectedAreasByFarm(farmId: string): Promise<AffectedAreaRecord[]>;
}
