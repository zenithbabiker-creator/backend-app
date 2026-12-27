import { computeNameSimilarity, haversineDistanceMeters } from './geo.ts';
import type { DomainStore, SqlExecutor } from './repository.ts';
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

interface FarmRow {
  farm_id: string;
  short_code: string;
  farm_name_or_code: string;
  farmer_reference: string | null;
  state: string;
  locality: string;
  area_name: string;
  latitude: number | null;
  longitude: number | null;
  gps_accuracy_meters: number | null;
  location_quality: FarmRecord['locationQuality'];
  location_captured_at: string | Date | null;
  crop_type: string | null;
  potato_variety: string | null;
  planting_date: string | Date | null;
  planting_date_precision: FarmRecord['plantingDatePrecision'];
  planting_date_source: string | null;
  farm_area_hectares: number | null;
  notes: string | null;
  diagnosis_summary_status: FarmRecord['diagnosisSummaryStatus'];
  owner_user_id: string;
  assigned_expert_user_ids: string[];
  registered_at: string | Date;
  registered_by_name: string;
  installation_id: string | null;
  created_at: string | Date;
  updated_at: string | Date;
  created_by_user_id: string;
  updated_by_user_id: string;
}

interface BoundaryRow {
  boundary_id: string;
  farm_id: string;
  version_number: number;
  label: string | null;
  geometry_type: FarmBoundaryRecord['geometryType'];
  raw_geojson: string;
  srid: 4326;
  is_geometry_valid: boolean;
  geometry_validation_reason: string | null;
  server_area_hectares: number | null;
  server_centroid_lat: number | null;
  server_centroid_lon: number | null;
  client_area_hectares: number | null;
  client_centroid_lat: number | null;
  client_centroid_lon: number | null;
  boundary_source: FarmBoundaryRecord['boundarySource'];
  boundary_quality: FarmBoundaryRecord['boundaryQuality'];
  captured_at: string | Date;
  notes: string | null;
  is_current: boolean;
  installation_id: string | null;
  created_at: string | Date;
  server_received_at: string | Date;
  created_by_user_id: string;
}

interface VisitRow {
  visit_id: string;
  farm_id: string;
  visited_at: string | Date;
  recorded_by_user_id: string;
  recorded_by_name: string;
  latitude: number | null;
  longitude: number | null;
  gps_accuracy_meters: number | null;
  location_quality: VisitRecord['locationQuality'];
  location_captured_at: string | Date | null;
  growth_stage: VisitRecord['growthStage'];
  symptom_status: VisitRecord['symptomStatus'];
  symptom_severity: VisitRecord['symptomSeverity'];
  first_symptom_observed_at: string | Date | null;
  observation_source: VisitRecord['observationSource'];
  field_notes: string | null;
  review_status: VisitRecord['reviewStatus'];
  sync_status: VisitRecord['syncStatus'];
  idempotency_key: string | null;
  client_created_at: string | Date | null;
  installation_id: string | null;
  server_received_at: string | Date;
  created_by_user_id: string;
}

interface ReviewEventRow {
  event_id: string;
  visit_id: string;
  farm_id: string;
  previous_status: VisitReviewStatusEventRecord['previousStatus'];
  new_status: VisitReviewStatusEventRecord['newStatus'];
  reason: string | null;
  changed_by_user_id: string;
  changed_at: string | Date;
}

interface SymptomRow {
  symptom_id: string;
  farm_id: string;
  visit_id: string;
  category: VisitSymptomRecord['category'];
  affected_part: string | null;
  description: string;
  severity: VisitSymptomRecord['severity'];
  notes: string | null;
  installation_id: string | null;
  observed_at: string | Date | null;
  created_at: string | Date;
  server_received_at: string | Date;
  created_by_user_id: string;
}

interface AffectedAreaRow {
  area_id: string;
  farm_id: string;
  visit_id: string;
  area_type: AffectedAreaRecord['areaType'];
  geometry_type: AffectedAreaRecord['geometryType'];
  raw_geojson: string;
  srid: 4326;
  is_geometry_valid: boolean;
  geometry_validation_reason: string | null;
  server_area_hectares: number | null;
  server_centroid_lat: number | null;
  server_centroid_lon: number | null;
  client_area_hectares: number | null;
  geometry_quality: AffectedAreaRecord['geometryQuality'];
  captured_at: string | Date;
  description: string | null;
  notes: string | null;
  installation_id: string | null;
  created_at: string | Date;
  server_received_at: string | Date;
  created_by_user_id: string;
}

interface DuplicateCandidateRow {
  farm_id: string;
  short_code: string;
  farm_name_or_code: string;
  state: string;
  locality: string;
  area_name: string;
  latitude: number | null;
  longitude: number | null;
  distance_meters: number | null;
  name_similarity: number | null;
}

function toIso(val: string | Date): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function toNullableIso(val: string | Date | null): string | null {
  return val === null ? null : toIso(val);
}

function mapFarmRow(r: FarmRow): FarmRecord {
  return {
    farmId: r.farm_id,
    shortCode: r.short_code,
    farmNameOrCode: r.farm_name_or_code,
    farmerReference: r.farmer_reference,
    state: r.state,
    locality: r.locality,
    areaName: r.area_name,
    latitude: r.latitude,
    longitude: r.longitude,
    gpsAccuracyMeters: r.gps_accuracy_meters,
    locationQuality: r.location_quality,
    locationCapturedAt: toNullableIso(r.location_captured_at),
    cropType: r.crop_type,
    potatoVariety: r.potato_variety,
    plantingDate: toNullableIso(r.planting_date),
    plantingDatePrecision: r.planting_date_precision,
    plantingDateSource: r.planting_date_source,
    farmAreaHectares: r.farm_area_hectares,
    notes: r.notes,
    diagnosisSummaryStatus: r.diagnosis_summary_status,
    ownerUserId: r.owner_user_id,
    assignedExpertUserIds: [...(r.assigned_expert_user_ids ?? [])],
    registeredAt: toIso(r.registered_at),
    registeredByName: r.registered_by_name,
    installationId: r.installation_id,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
    createdByUserId: r.created_by_user_id,
    updatedByUserId: r.updated_by_user_id,
  };
}

function mapBoundaryRow(r: BoundaryRow): FarmBoundaryRecord {
  return {
    boundaryId: r.boundary_id,
    farmId: r.farm_id,
    versionNumber: r.version_number,
    label: r.label,
    geometryType: r.geometry_type,
    rawGeoJson: r.raw_geojson,
    srid: 4326,
    isGeometryValid: r.is_geometry_valid,
    geometryValidationReason: r.geometry_validation_reason,
    serverAreaHectares: r.server_area_hectares,
    serverCentroidLat: r.server_centroid_lat,
    serverCentroidLon: r.server_centroid_lon,
    clientAreaHectares: r.client_area_hectares,
    clientCentroidLat: r.client_centroid_lat,
    clientCentroidLon: r.client_centroid_lon,
    boundarySource: r.boundary_source,
    boundaryQuality: r.boundary_quality,
    capturedAt: toIso(r.captured_at),
    notes: r.notes,
    isCurrent: r.is_current,
    installationId: r.installation_id,
    createdAt: toIso(r.created_at),
    serverReceivedAt: toIso(r.server_received_at),
    createdByUserId: r.created_by_user_id,
    warnings: [],
  };
}

function mapVisitRow(r: VisitRow): VisitRecord {
  return {
    visitId: r.visit_id,
    farmId: r.farm_id,
    visitedAt: toIso(r.visited_at),
    recordedByUserId: r.recorded_by_user_id,
    recordedByName: r.recorded_by_name,
    latitude: r.latitude,
    longitude: r.longitude,
    gpsAccuracyMeters: r.gps_accuracy_meters,
    locationQuality: r.location_quality,
    locationCapturedAt: toNullableIso(r.location_captured_at),
    growthStage: r.growth_stage,
    symptomStatus: r.symptom_status,
    symptomSeverity: r.symptom_severity,
    firstSymptomObservedAt: toNullableIso(r.first_symptom_observed_at),
    observationSource: r.observation_source,
    fieldNotes: r.field_notes,
    reviewStatus: r.review_status,
    syncStatus: r.sync_status,
    idempotencyKey: r.idempotency_key,
    clientCreatedAt: toNullableIso(r.client_created_at),
    installationId: r.installation_id,
    serverReceivedAt: toIso(r.server_received_at),
    createdByUserId: r.created_by_user_id,
  };
}

function mapReviewEventRow(r: ReviewEventRow): VisitReviewStatusEventRecord {
  return {
    eventId: r.event_id,
    visitId: r.visit_id,
    farmId: r.farm_id,
    previousStatus: r.previous_status,
    newStatus: r.new_status,
    reason: r.reason,
    changedByUserId: r.changed_by_user_id,
    changedAt: toIso(r.changed_at),
  };
}

function mapSymptomRow(r: SymptomRow): VisitSymptomRecord {
  return {
    symptomId: r.symptom_id,
    farmId: r.farm_id,
    visitId: r.visit_id,
    category: r.category,
    affectedPart: r.affected_part,
    description: r.description,
    severity: r.severity,
    notes: r.notes,
    installationId: r.installation_id,
    observedAt: toNullableIso(r.observed_at),
    createdAt: toIso(r.created_at),
    serverReceivedAt: toIso(r.server_received_at),
    createdByUserId: r.created_by_user_id,
  };
}

function mapAffectedAreaRow(r: AffectedAreaRow): AffectedAreaRecord {
  return {
    areaId: r.area_id,
    farmId: r.farm_id,
    visitId: r.visit_id,
    areaType: r.area_type,
    geometryType: r.geometry_type,
    rawGeoJson: r.raw_geojson,
    srid: 4326,
    isGeometryValid: r.is_geometry_valid,
    geometryValidationReason: r.geometry_validation_reason,
    serverAreaHectares: r.server_area_hectares,
    serverCentroidLat: r.server_centroid_lat,
    serverCentroidLon: r.server_centroid_lon,
    clientAreaHectares: r.client_area_hectares,
    geometryQuality: r.geometry_quality,
    capturedAt: toIso(r.captured_at),
    description: r.description,
    notes: r.notes,
    installationId: r.installation_id,
    createdAt: toIso(r.created_at),
    serverReceivedAt: toIso(r.server_received_at),
    createdByUserId: r.created_by_user_id,
    warnings: [],
  };
}

/**
 * Parameterized PostgreSQL/PostGIS implementation of DomainStore.
 * All spatial operations execute inside PostGIS (EPSG:4326) with bind parameters only.
 */
export class PostgresDomainStore implements DomainStore {
  constructor(private readonly db: SqlExecutor) {}

  private async runTx<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    if (this.db.withTransaction) {
      return this.db.withTransaction(fn);
    }
    await this.db.query('BEGIN');
    try {
      const result = await fn(this.db);
      await this.db.query('COMMIT');
      return result;
    } catch (err) {
      await this.db.query('ROLLBACK');
      throw err;
    }
  }

  public async createFarm(farm: FarmRecord): Promise<FarmRecord> {
    const res = await this.db.query<FarmRow>(
      `INSERT INTO farms (
        farm_id, short_code, farm_name_or_code, farmer_reference,
        state, locality, area_name,
        latitude, longitude, location_geom, gps_accuracy_meters, location_quality, location_captured_at,
        crop_type, potato_variety, planting_date, planting_date_precision, planting_date_source,
        farm_area_hectares, notes, diagnosis_summary_status,
        owner_user_id, assigned_expert_user_ids, registered_at, registered_by_name, installation_id,
        created_at, updated_at, created_by_user_id, updated_by_user_id
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7,
        $8, $9,
        CASE WHEN $8::double precision IS NOT NULL AND $9::double precision IS NOT NULL
             THEN ST_SetSRID(ST_MakePoint($9::double precision, $8::double precision), 4326)
             ELSE NULL END,
        $10, $11, $12,
        $13, $14, $15, $16, $17,
        $18, $19, $20,
        $21, $22::uuid[], $23, $24, $25,
        $26, $27, $28, $29
      ) RETURNING *`,
      [
        farm.farmId,
        farm.shortCode,
        farm.farmNameOrCode,
        farm.farmerReference,
        farm.state,
        farm.locality,
        farm.areaName,
        farm.latitude,
        farm.longitude,
        farm.gpsAccuracyMeters,
        farm.locationQuality,
        farm.locationCapturedAt,
        farm.cropType,
        farm.potatoVariety,
        farm.plantingDate,
        farm.plantingDatePrecision,
        farm.plantingDateSource,
        farm.farmAreaHectares,
        farm.notes,
        farm.diagnosisSummaryStatus,
        farm.ownerUserId,
        farm.assignedExpertUserIds,
        farm.registeredAt,
        farm.registeredByName,
        farm.installationId,
        farm.createdAt,
        farm.updatedAt,
        farm.createdByUserId,
        farm.updatedByUserId,
      ],
    );
    return mapFarmRow(res.rows[0]);
  }

  public async getFarmById(farmId: string): Promise<FarmRecord | null> {
    const res = await this.db.query<FarmRow>(
      'SELECT * FROM farms WHERE farm_id = $1 LIMIT 1',
      [farmId],
    );
    return res.rows[0] ? mapFarmRow(res.rows[0]) : null;
  }

  public async updateFarm(farm: FarmRecord): Promise<FarmRecord> {
    const res = await this.db.query<FarmRow>(
      `UPDATE farms SET
        farm_name_or_code = $2,
        farmer_reference = $3,
        area_name = $4,
        latitude = $5,
        longitude = $6,
        location_geom = CASE
          WHEN $5::double precision IS NOT NULL AND $6::double precision IS NOT NULL
          THEN ST_SetSRID(ST_MakePoint($6::double precision, $5::double precision), 4326)
          ELSE NULL
        END,
        gps_accuracy_meters = $7,
        location_quality = $8,
        location_captured_at = $9,
        crop_type = $10,
        potato_variety = $11,
        planting_date = $12,
        planting_date_precision = $13,
        planting_date_source = $14,
        farm_area_hectares = $15,
        notes = $16,
        assigned_expert_user_ids = $17::uuid[],
        updated_at = $18,
        updated_by_user_id = $19
      WHERE farm_id = $1
      RETURNING *`,
      [
        farm.farmId,
        farm.farmNameOrCode,
        farm.farmerReference,
        farm.areaName,
        farm.latitude,
        farm.longitude,
        farm.gpsAccuracyMeters,
        farm.locationQuality,
        farm.locationCapturedAt,
        farm.cropType,
        farm.potatoVariety,
        farm.plantingDate,
        farm.plantingDatePrecision,
        farm.plantingDateSource,
        farm.farmAreaHectares,
        farm.notes,
        farm.assignedExpertUserIds,
        farm.updatedAt,
        farm.updatedByUserId,
      ],
    );
    return mapFarmRow(res.rows[0]);
  }

  public async listFarms(): Promise<FarmRecord[]> {
    const res = await this.db.query<FarmRow>(
      'SELECT * FROM farms ORDER BY created_at DESC',
    );
    return res.rows.map(mapFarmRow);
  }

  public async findDuplicateFarmCandidates(
    input: DuplicateSearchInput,
  ): Promise<DuplicateFarmCandidate[]> {
    const radiusMeters = Math.min(5000, Math.max(10, input.radiusMeters ?? 500));
    const limit = Math.min(50, Math.max(1, input.limit ?? 10));
    const hasPoint =
      typeof input.latitude === 'number' && typeof input.longitude === 'number';
    const hasName = Boolean(input.farmNameOrCode?.trim());

    const res = await this.db.query<DuplicateCandidateRow>(
      `SELECT
        f.farm_id,
        f.short_code,
        f.farm_name_or_code,
        f.state,
        f.locality,
        f.area_name,
        f.latitude,
        f.longitude,
        CASE
          WHEN $1::double precision IS NOT NULL AND $2::double precision IS NOT NULL AND f.location_geom IS NOT NULL
          THEN ST_Distance(
            f.location_geom::geography,
            ST_SetSRID(ST_MakePoint($2::double precision, $1::double precision), 4326)::geography
          )
          ELSE NULL
        END AS distance_meters,
        CASE
          WHEN $3::text IS NOT NULL
          THEN similarity(lower(f.farm_name_or_code), lower($3::text))
          ELSE 0
        END AS name_similarity
      FROM farms f
      WHERE ($4::uuid IS NULL OR f.farm_id <> $4::uuid)
        AND (
          ($1::double precision IS NOT NULL AND $2::double precision IS NOT NULL AND f.location_geom IS NOT NULL AND
           ST_DWithin(
             f.location_geom::geography,
             ST_SetSRID(ST_MakePoint($2::double precision, $1::double precision), 4326)::geography,
             $5::double precision
           ))
          OR ($3::text IS NOT NULL AND similarity(lower(f.farm_name_or_code), lower($3::text)) >= 0.35)
          OR ($6::text IS NOT NULL AND $7::text IS NOT NULL AND lower(f.state) = lower($6::text) AND lower(f.locality) = lower($7::text))
        )
      ORDER BY distance_meters ASC NULLS LAST, name_similarity DESC
      LIMIT $8`,
      [
        hasPoint ? input.latitude : null,
        hasPoint ? input.longitude : null,
        hasName ? input.farmNameOrCode!.trim() : null,
        input.excludeFarmId ?? null,
        radiusMeters,
        input.state?.trim() || null,
        input.locality?.trim() || null,
        limit,
      ],
    );

    const candidates: DuplicateFarmCandidate[] = [];
    for (const row of res.rows) {
      const distanceMeters =
        row.distance_meters !== null
          ? Number(row.distance_meters.toFixed(2))
          : hasPoint && row.latitude !== null && row.longitude !== null
            ? Number(
                haversineDistanceMeters(
                  input.latitude!,
                  input.longitude!,
                  row.latitude,
                  row.longitude,
                ).toFixed(2),
              )
            : null;
      const nameSimilarity = hasName
        ? (row.name_similarity ??
          computeNameSimilarity(input.farmNameOrCode!, row.farm_name_or_code))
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
        row.state.toLowerCase() === input.state.trim().toLowerCase() &&
        row.locality.toLowerCase() === input.locality.trim().toLowerCase()
      ) {
        reasons.push('SAME_STATE_AND_LOCALITY');
        score += 0.15;
      }

      if (reasons.length === 0) continue;
      candidates.push({
        farmId: row.farm_id,
        shortCode: row.short_code,
        farmNameOrCode: row.farm_name_or_code,
        state: row.state,
        locality: row.locality,
        areaName: row.area_name,
        distanceMeters,
        nameSimilarity: Number(nameSimilarity.toFixed(4)),
        matchReasons: reasons,
        matchScore: Number(Math.min(1, score).toFixed(3)),
        autoMerged: false,
      });
    }

    return candidates.sort((a, b) => b.matchScore - a.matchScore);
  }

  public async createBoundaryVersion(
    boundary: Omit<FarmBoundaryRecord, 'versionNumber' | 'warnings'>,
  ): Promise<FarmBoundaryRecord> {
    return this.runTx(async (tx) => {
      // Lock parent farm row to serialize concurrent version increments
      await tx.query('SELECT farm_id FROM farms WHERE farm_id = $1 FOR UPDATE', [
        boundary.farmId,
      ]);

      const versionRes = await tx.query<{ next_version: number }>(
        `SELECT COALESCE(MAX(version_number), 0) + 1 AS next_version
         FROM farm_boundaries WHERE farm_id = $1`,
        [boundary.farmId],
      );
      const nextVersion = Number(versionRes.rows[0]?.next_version ?? 1);

      await tx.query(
        `UPDATE farm_boundaries SET is_current = FALSE
         WHERE farm_id = $1 AND is_current = TRUE`,
        [boundary.farmId],
      );

      // Compute authoritative PostGIS validation, area (hectares), and centroid
      const insertRes = await tx.query<BoundaryRow>(
        `WITH parsed AS (
           SELECT ST_SetSRID(ST_GeomFromGeoJSON($5), 4326) AS g
         )
         INSERT INTO farm_boundaries (
           boundary_id, farm_id, version_number, label, geometry_type,
           raw_geojson, geom, srid, is_geometry_valid, geometry_validation_reason,
           server_area_hectares, server_centroid_lat, server_centroid_lon,
           client_area_hectares, client_centroid_lat, client_centroid_lon,
           boundary_source, boundary_quality, captured_at, notes, is_current,
           installation_id, created_at, server_received_at, created_by_user_id
         )
         SELECT
           $1, $2, $3, $4, $6,
           $5, p.g, 4326, ST_IsValid(p.g),
           CASE WHEN ST_IsValid(p.g) THEN NULL ELSE ST_IsValidReason(p.g) END,
           CASE WHEN ST_IsValid(p.g) THEN ST_Area(p.g::geography) / 10000.0 ELSE NULL END,
           ST_Y(ST_Centroid(p.g)),
           ST_X(ST_Centroid(p.g)),
           $7, $8, $9,
           $10, $11, $12, $13, TRUE,
           $14, $15, NOW(), $16
         FROM parsed p
         RETURNING *`,
        [
          boundary.boundaryId,
          boundary.farmId,
          nextVersion,
          boundary.label,
          boundary.rawGeoJson,
          boundary.geometryType,
          boundary.clientAreaHectares,
          boundary.clientCentroidLat,
          boundary.clientCentroidLon,
          boundary.boundarySource,
          boundary.boundaryQuality,
          boundary.capturedAt,
          boundary.notes,
          boundary.installationId,
          boundary.createdAt,
          boundary.createdByUserId,
        ],
      );
      return mapBoundaryRow(insertRes.rows[0]);
    });
  }

  public async listBoundaryVersions(farmId: string): Promise<FarmBoundaryRecord[]> {
    const res = await this.db.query<BoundaryRow>(
      `SELECT * FROM farm_boundaries
       WHERE farm_id = $1
       ORDER BY version_number DESC`,
      [farmId],
    );
    return res.rows.map(mapBoundaryRow);
  }

  public async getCurrentBoundary(farmId: string): Promise<FarmBoundaryRecord | null> {
    const res = await this.db.query<BoundaryRow>(
      `SELECT * FROM farm_boundaries
       WHERE farm_id = $1 AND is_current = TRUE
       LIMIT 1`,
      [farmId],
    );
    return res.rows[0] ? mapBoundaryRow(res.rows[0]) : null;
  }

  public async createVisit(visit: VisitRecord): Promise<VisitRecord> {
    const res = await this.db.query<VisitRow>(
      `INSERT INTO visits (
        visit_id, farm_id, visited_at, recorded_by_user_id, recorded_by_name,
        latitude, longitude, location_geom, gps_accuracy_meters, location_quality, location_captured_at,
        growth_stage, symptom_status, symptom_severity, first_symptom_observed_at,
        observation_source, field_notes, review_status, sync_status,
        idempotency_key, client_created_at, installation_id, server_received_at, created_by_user_id
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7,
        CASE WHEN $6::double precision IS NOT NULL AND $7::double precision IS NOT NULL
             THEN ST_SetSRID(ST_MakePoint($7::double precision, $6::double precision), 4326)
             ELSE NULL END,
        $8, $9, $10,
        $11, $12, $13, $14,
        $15, $16, $17, $18,
        $19, $20, $21, NOW(), $22
      ) RETURNING *`,
      [
        visit.visitId,
        visit.farmId,
        visit.visitedAt,
        visit.recordedByUserId,
        visit.recordedByName,
        visit.latitude,
        visit.longitude,
        visit.gpsAccuracyMeters,
        visit.locationQuality,
        visit.locationCapturedAt,
        visit.growthStage,
        visit.symptomStatus,
        visit.symptomSeverity,
        visit.firstSymptomObservedAt,
        visit.observationSource,
        visit.fieldNotes,
        visit.reviewStatus,
        visit.syncStatus,
        visit.idempotencyKey,
        visit.clientCreatedAt,
        visit.installationId,
        visit.createdByUserId,
      ],
    );
    return mapVisitRow(res.rows[0]);
  }

  public async getVisitById(visitId: string): Promise<VisitRecord | null> {
    const res = await this.db.query<VisitRow>(
      'SELECT * FROM visits WHERE visit_id = $1 LIMIT 1',
      [visitId],
    );
    return res.rows[0] ? mapVisitRow(res.rows[0]) : null;
  }

  public async getVisitByIdempotencyKey(
    recordedByUserId: string,
    idempotencyKey: string,
  ): Promise<VisitRecord | null> {
    const res = await this.db.query<VisitRow>(
      `SELECT * FROM visits
       WHERE recorded_by_user_id = $1 AND idempotency_key = $2
       LIMIT 1`,
      [recordedByUserId, idempotencyKey],
    );
    return res.rows[0] ? mapVisitRow(res.rows[0]) : null;
  }

  public async listVisitsByFarm(farmId: string): Promise<VisitRecord[]> {
    const res = await this.db.query<VisitRow>(
      `SELECT * FROM visits
       WHERE farm_id = $1
       ORDER BY visited_at DESC, server_received_at DESC`,
      [farmId],
    );
    return res.rows.map(mapVisitRow);
  }

  public async appendVisitReviewStatusEvent(
    event: VisitReviewStatusEventRecord,
  ): Promise<VisitReviewStatusEventRecord> {
    const res = await this.db.query<ReviewEventRow>(
      `INSERT INTO visit_review_status_events (
        event_id, visit_id, farm_id, previous_status, new_status, reason, changed_by_user_id, changed_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *`,
      [
        event.eventId,
        event.visitId,
        event.farmId,
        event.previousStatus,
        event.newStatus,
        event.reason,
        event.changedByUserId,
        event.changedAt,
      ],
    );
    return mapReviewEventRow(res.rows[0]);
  }

  public async listVisitReviewStatusEvents(
    visitId: string,
  ): Promise<VisitReviewStatusEventRecord[]> {
    const res = await this.db.query<ReviewEventRow>(
      `SELECT * FROM visit_review_status_events
       WHERE visit_id = $1
       ORDER BY changed_at DESC`,
      [visitId],
    );
    return res.rows.map(mapReviewEventRow);
  }

  public async createSymptom(symptom: VisitSymptomRecord): Promise<VisitSymptomRecord> {
    const res = await this.db.query<SymptomRow>(
      `INSERT INTO visit_symptoms (
        symptom_id, farm_id, visit_id, category, affected_part,
        description, severity, notes, installation_id, observed_at,
        created_at, server_received_at, created_by_user_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), $12)
      RETURNING *`,
      [
        symptom.symptomId,
        symptom.farmId,
        symptom.visitId,
        symptom.category,
        symptom.affectedPart,
        symptom.description,
        symptom.severity,
        symptom.notes,
        symptom.installationId,
        symptom.observedAt,
        symptom.createdAt,
        symptom.createdByUserId,
      ],
    );
    return mapSymptomRow(res.rows[0]);
  }

  public async getSymptomById(symptomId: string): Promise<VisitSymptomRecord | null> {
    const res = await this.db.query<SymptomRow>(
      'SELECT * FROM visit_symptoms WHERE symptom_id = $1 LIMIT 1',
      [symptomId],
    );
    return res.rows[0] ? mapSymptomRow(res.rows[0]) : null;
  }

  public async listSymptomsByVisit(visitId: string): Promise<VisitSymptomRecord[]> {
    const res = await this.db.query<SymptomRow>(
      'SELECT * FROM visit_symptoms WHERE visit_id = $1 ORDER BY created_at ASC',
      [visitId],
    );
    return res.rows.map(mapSymptomRow);
  }

  public async createAffectedArea(
    area: Omit<AffectedAreaRecord, 'warnings'>,
  ): Promise<AffectedAreaRecord> {
    const res = await this.db.query<AffectedAreaRow>(
      `WITH parsed AS (
         SELECT ST_SetSRID(ST_GeomFromGeoJSON($5), 4326) AS g
       )
       INSERT INTO affected_areas (
         area_id, farm_id, visit_id, area_type, geometry_type,
         raw_geojson, geom, srid, is_geometry_valid, geometry_validation_reason,
         server_area_hectares, server_centroid_lat, server_centroid_lon,
         client_area_hectares, geometry_quality, captured_at,
         description, notes, installation_id, created_at, server_received_at, created_by_user_id
       )
       SELECT
         $1, $2, $3, $4, $6,
         $5, p.g, 4326, ST_IsValid(p.g),
         CASE WHEN ST_IsValid(p.g) THEN NULL ELSE ST_IsValidReason(p.g) END,
         CASE WHEN GeometryType(p.g) IN ('POLYGON', 'MULTIPOLYGON') AND ST_IsValid(p.g)
              THEN ST_Area(p.g::geography) / 10000.0
              ELSE NULL END,
         ST_Y(ST_Centroid(p.g)),
         ST_X(ST_Centroid(p.g)),
         $7, $8, $9,
         $10, $11, $12, $13, NOW(), $14
       FROM parsed p
       RETURNING *`,
      [
        area.areaId,
        area.farmId,
        area.visitId,
        area.areaType,
        area.rawGeoJson,
        area.geometryType,
        area.clientAreaHectares,
        area.geometryQuality,
        area.capturedAt,
        area.description,
        area.notes,
        area.installationId,
        area.createdAt,
        area.createdByUserId,
      ],
    );
    return mapAffectedAreaRow(res.rows[0]);
  }

  public async getAffectedAreaById(areaId: string): Promise<AffectedAreaRecord | null> {
    const res = await this.db.query<AffectedAreaRow>(
      'SELECT * FROM affected_areas WHERE area_id = $1 LIMIT 1',
      [areaId],
    );
    return res.rows[0] ? mapAffectedAreaRow(res.rows[0]) : null;
  }

  public async listAffectedAreasByVisit(visitId: string): Promise<AffectedAreaRecord[]> {
    const res = await this.db.query<AffectedAreaRow>(
      'SELECT * FROM affected_areas WHERE visit_id = $1 ORDER BY captured_at ASC',
      [visitId],
    );
    return res.rows.map(mapAffectedAreaRow);
  }

  public async listAffectedAreasByFarm(farmId: string): Promise<AffectedAreaRecord[]> {
    const res = await this.db.query<AffectedAreaRow>(
      'SELECT * FROM affected_areas WHERE farm_id = $1 ORDER BY captured_at DESC',
      [farmId],
    );
    return res.rows.map(mapAffectedAreaRow);
  }
}
