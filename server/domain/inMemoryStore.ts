import { computeNameSimilarity, haversineDistanceMeters } from './geo.ts';
import type { DomainStore } from './repository.ts';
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

/**
 * Deterministic in-memory DomainStore test double enforcing the same uniqueness,
 * versioning, immutability, and composite FK invariants as the PostgreSQL/PostGIS schema.
 * NOT a substitute for live PostgreSQL/PostGIS execution.
 */
export class InMemoryDomainStore implements DomainStore {
  private readonly farms = new Map<string, FarmRecord>();
  private readonly boundaries = new Map<string, FarmBoundaryRecord>();
  private readonly visits = new Map<string, VisitRecord>();
  private readonly reviewEvents = new Map<string, VisitReviewStatusEventRecord>();
  private readonly symptoms = new Map<string, VisitSymptomRecord>();
  private readonly affectedAreas = new Map<string, AffectedAreaRecord>();

  public async createFarm(farm: FarmRecord): Promise<FarmRecord> {
    if (this.farms.has(farm.farmId)) {
      throw new Error(`DUPLICATE_FARM:${farm.farmId}`);
    }
    const copy = structuredClone(farm);
    this.farms.set(copy.farmId, copy);
    return structuredClone(copy);
  }

  public async getFarmById(farmId: string): Promise<FarmRecord | null> {
    const found = this.farms.get(farmId);
    return found ? structuredClone(found) : null;
  }

  public async updateFarm(farm: FarmRecord): Promise<FarmRecord> {
    if (!this.farms.has(farm.farmId)) {
      throw new Error(`FARM_NOT_FOUND:${farm.farmId}`);
    }
    const copy = structuredClone(farm);
    this.farms.set(copy.farmId, copy);
    return structuredClone(copy);
  }

  public async listFarms(): Promise<FarmRecord[]> {
    return [...this.farms.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
      .map((f) => structuredClone(f));
  }

  public async findDuplicateFarmCandidates(
    input: DuplicateSearchInput,
  ): Promise<DuplicateFarmCandidate[]> {
    const radiusMeters = Math.min(5000, Math.max(10, input.radiusMeters ?? 500));
    const limit = Math.min(50, Math.max(1, input.limit ?? 10));
    const hasPoint =
      typeof input.latitude === 'number' && typeof input.longitude === 'number';
    const hasName = Boolean(input.farmNameOrCode?.trim());

    const results: DuplicateFarmCandidate[] = [];
    for (const farm of this.farms.values()) {
      if (input.excludeFarmId && farm.farmId === input.excludeFarmId) continue;

      let distanceMeters: number | null = null;
      if (
        hasPoint &&
        farm.latitude !== null &&
        farm.longitude !== null
      ) {
        distanceMeters = Number(
          haversineDistanceMeters(
            input.latitude!,
            input.longitude!,
            farm.latitude,
            farm.longitude,
          ).toFixed(2),
        );
      }

      const nameSimilarity = hasName
        ? computeNameSimilarity(input.farmNameOrCode!, farm.farmNameOrCode)
        : 0;

      const reasons: string[] = [];
      let score = 0;

      if (distanceMeters !== null && distanceMeters <= radiusMeters) {
        reasons.push(`WITHIN_${Math.round(radiusMeters)}M`);
        score += distanceMeters <= 50 ? 0.6 : distanceMeters <= 200 ? 0.45 : 0.3;
      }
      if (hasName && nameSimilarity >= 0.35) {
        reasons.push('SIMILAR_NAME');
        score += Math.min(0.4, nameSimilarity * 0.45);
      }
      if (
        input.state &&
        input.locality &&
        farm.state.toLowerCase() === input.state.trim().toLowerCase() &&
        farm.locality.toLowerCase() === input.locality.trim().toLowerCase()
      ) {
        reasons.push('SAME_STATE_AND_LOCALITY');
        score += 0.15;
      }

      if (reasons.length === 0) continue;
      results.push({
        farmId: farm.farmId,
        shortCode: farm.shortCode,
        farmNameOrCode: farm.farmNameOrCode,
        state: farm.state,
        locality: farm.locality,
        areaName: farm.areaName,
        distanceMeters,
        nameSimilarity,
        matchReasons: reasons,
        matchScore: Number(Math.min(1, score).toFixed(3)),
        autoMerged: false,
      });
    }

    return results
      .sort((a, b) => {
        if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
        if (a.distanceMeters !== null && b.distanceMeters !== null) {
          return a.distanceMeters - b.distanceMeters;
        }
        return b.nameSimilarity - a.nameSimilarity;
      })
      .slice(0, limit);
  }

  public async createBoundaryVersion(
    boundary: Omit<FarmBoundaryRecord, 'versionNumber' | 'warnings'>,
  ): Promise<FarmBoundaryRecord> {
    if (!this.farms.has(boundary.farmId)) {
      throw new Error(`FK_FARM_NOT_FOUND:${boundary.farmId}`);
    }
    if (this.boundaries.has(boundary.boundaryId)) {
      throw new Error(`DUPLICATE_BOUNDARY:${boundary.boundaryId}`);
    }

    let maxVersion = 0;
    for (const b of this.boundaries.values()) {
      if (b.farmId === boundary.farmId) {
        if (b.versionNumber > maxVersion) maxVersion = b.versionNumber;
        if (b.isCurrent) {
          this.boundaries.set(b.boundaryId, { ...b, isCurrent: false });
        }
      }
    }

    const saved: FarmBoundaryRecord = {
      ...structuredClone(boundary),
      versionNumber: maxVersion + 1,
      isCurrent: true,
      warnings: [],
    };
    this.boundaries.set(saved.boundaryId, saved);
    return structuredClone(saved);
  }

  public async listBoundaryVersions(farmId: string): Promise<FarmBoundaryRecord[]> {
    return [...this.boundaries.values()]
      .filter((b) => b.farmId === farmId)
      .sort((a, b) => b.versionNumber - a.versionNumber)
      .map((b) => structuredClone(b));
  }

  public async getCurrentBoundary(farmId: string): Promise<FarmBoundaryRecord | null> {
    for (const b of this.boundaries.values()) {
      if (b.farmId === farmId && b.isCurrent) return structuredClone(b);
    }
    return null;
  }

  public async createVisit(visit: VisitRecord): Promise<VisitRecord> {
    if (!this.farms.has(visit.farmId)) {
      throw new Error(`FK_FARM_NOT_FOUND:${visit.farmId}`);
    }
    if (this.visits.has(visit.visitId)) {
      throw new Error(`DUPLICATE_VISIT:${visit.visitId}`);
    }
    if (visit.idempotencyKey) {
      const existing = await this.getVisitByIdempotencyKey(
        visit.recordedByUserId,
        visit.idempotencyKey,
      );
      if (existing) {
        throw new Error(`DUPLICATE_VISIT_IDEMPOTENCY:${visit.idempotencyKey}`);
      }
    }
    const copy = structuredClone(visit);
    this.visits.set(copy.visitId, copy);
    return structuredClone(copy);
  }

  public async getVisitById(visitId: string): Promise<VisitRecord | null> {
    const found = this.visits.get(visitId);
    return found ? structuredClone(found) : null;
  }

  public async getVisitByIdempotencyKey(
    recordedByUserId: string,
    idempotencyKey: string,
  ): Promise<VisitRecord | null> {
    for (const v of this.visits.values()) {
      if (
        v.recordedByUserId === recordedByUserId &&
        v.idempotencyKey === idempotencyKey
      ) {
        return structuredClone(v);
      }
    }
    return null;
  }

  public async listVisitsByFarm(farmId: string): Promise<VisitRecord[]> {
    return [...this.visits.values()]
      .filter((v) => v.farmId === farmId)
      .sort((a, b) =>
        a.visitedAt < b.visitedAt ? 1 : a.visitedAt > b.visitedAt ? -1 : 0,
      )
      .map((v) => structuredClone(v));
  }

  public async appendVisitReviewStatusEvent(
    event: VisitReviewStatusEventRecord,
  ): Promise<VisitReviewStatusEventRecord> {
    const visit = this.visits.get(event.visitId);
    if (!visit || visit.farmId !== event.farmId) {
      throw new Error(`FK_VISIT_FARM_MISMATCH:${event.visitId}`);
    }
    const copy = structuredClone(event);
    this.reviewEvents.set(copy.eventId, copy);
    return structuredClone(copy);
  }

  public async listVisitReviewStatusEvents(
    visitId: string,
  ): Promise<VisitReviewStatusEventRecord[]> {
    return [...this.reviewEvents.values()]
      .filter((e) => e.visitId === visitId)
      .sort((a, b) =>
        a.changedAt < b.changedAt ? 1 : a.changedAt > b.changedAt ? -1 : 0,
      )
      .map((e) => structuredClone(e));
  }

  public async createSymptom(symptom: VisitSymptomRecord): Promise<VisitSymptomRecord> {
    const visit = this.visits.get(symptom.visitId);
    if (!visit || visit.farmId !== symptom.farmId) {
      throw new Error(`FK_VISIT_FARM_MISMATCH:${symptom.visitId}`);
    }
    if (this.symptoms.has(symptom.symptomId)) {
      throw new Error(`DUPLICATE_SYMPTOM:${symptom.symptomId}`);
    }
    const copy = structuredClone(symptom);
    this.symptoms.set(copy.symptomId, copy);
    return structuredClone(copy);
  }

  public async getSymptomById(symptomId: string): Promise<VisitSymptomRecord | null> {
    const found = this.symptoms.get(symptomId);
    return found ? structuredClone(found) : null;
  }

  public async listSymptomsByVisit(visitId: string): Promise<VisitSymptomRecord[]> {
    return [...this.symptoms.values()]
      .filter((s) => s.visitId === visitId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
      .map((s) => structuredClone(s));
  }

  public async createAffectedArea(
    area: Omit<AffectedAreaRecord, 'warnings'>,
  ): Promise<AffectedAreaRecord> {
    const visit = this.visits.get(area.visitId);
    if (!visit || visit.farmId !== area.farmId) {
      throw new Error(`FK_VISIT_FARM_MISMATCH:${area.visitId}`);
    }
    if (this.affectedAreas.has(area.areaId)) {
      throw new Error(`DUPLICATE_AFFECTED_AREA:${area.areaId}`);
    }
    const saved: AffectedAreaRecord = {
      ...structuredClone(area),
      warnings: [],
    };
    this.affectedAreas.set(saved.areaId, saved);
    return structuredClone(saved);
  }

  public async getAffectedAreaById(areaId: string): Promise<AffectedAreaRecord | null> {
    const found = this.affectedAreas.get(areaId);
    return found ? structuredClone(found) : null;
  }

  public async listAffectedAreasByVisit(visitId: string): Promise<AffectedAreaRecord[]> {
    return [...this.affectedAreas.values()]
      .filter((a) => a.visitId === visitId)
      .sort((a, b) =>
        a.capturedAt < b.capturedAt ? -1 : a.capturedAt > b.capturedAt ? 1 : 0,
      )
      .map((a) => structuredClone(a));
  }

  public async listAffectedAreasByFarm(farmId: string): Promise<AffectedAreaRecord[]> {
    return [...this.affectedAreas.values()]
      .filter((a) => a.farmId === farmId)
      .sort((a, b) =>
        a.capturedAt < b.capturedAt ? 1 : a.capturedAt > b.capturedAt ? -1 : 0,
      )
      .map((a) => structuredClone(a));
  }
}
