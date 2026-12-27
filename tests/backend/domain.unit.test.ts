import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  suggestLocationQualityFromAccuracy,
} from '../../server/domain/enums.ts';
import {
  computeNameSimilarity,
  enforceQualityIntegrity,
  haversineDistanceMeters,
  validateAffectedAreaGeoJson,
  validateBoundaryGeoJson,
  validateSrid,
} from '../../server/domain/geo.ts';
import { PostgresDomainStore } from '../../server/domain/postgresStore.ts';
import type { SqlExecutor, SqlQueryResult } from '../../server/domain/repository.ts';

const VALID_SQUARE_POLYGON = {
  type: 'Polygon',
  coordinates: [
    [
      [32.55, 15.55],
      [32.56, 15.55],
      [32.56, 15.56],
      [32.55, 15.56],
      [32.55, 15.55],
    ],
  ],
};

const VALID_MULTIPOLYGON = {
  type: 'MultiPolygon',
  coordinates: [
    VALID_SQUARE_POLYGON.coordinates,
    [
      [
        [32.57, 15.55],
        [32.58, 15.55],
        [32.58, 15.56],
        [32.57, 15.56],
        [32.57, 15.55],
      ],
    ],
  ],
};

describe('Phase B4 Geospatial validation & quality rules', () => {
  it('accepts WGS84 EPSG:4326 and rejects non-4326 SRIDs / CRS', () => {
    assert.equal(validateSrid(undefined), 4326);
    assert.equal(validateSrid(4326), 4326);
    assert.throws(() => validateSrid(3857), /EPSG:4326/);
    assert.throws(() =>
      validateBoundaryGeoJson({
        ...VALID_SQUARE_POLYGON,
        crs: { type: 'name', properties: { name: 'EPSG:3857' } },
      }),
    );
  });

  it('validates Polygon and MultiPolygon while preserving raw GeoJSON verbatim', () => {
    const rawStr = JSON.stringify(VALID_SQUARE_POLYGON, null, 2);
    const polyRes = validateBoundaryGeoJson(rawStr, 4326);
    assert.equal(polyRes.geometryType, 'POLYGON');
    assert.equal(polyRes.isValid, true);
    assert.equal(polyRes.rawGeoJson, rawStr);
    assert.ok((polyRes.areaHectares ?? 0) > 100);
    assert.equal(polyRes.warnings.length, 0);

    const multiRes = validateBoundaryGeoJson(VALID_MULTIPOLYGON, 4326);
    assert.equal(multiRes.geometryType, 'MULTIPOLYGON');
    assert.equal(multiRes.isValid, true);
    assert.ok((multiRes.areaHectares ?? 0) > (polyRes.areaHectares ?? 0));
  });

  it('flags self-intersecting polygons without discarding raw GeoJSON', () => {
    const bowtie = {
      type: 'Polygon',
      coordinates: [
        [
          [32.55, 15.55],
          [32.56, 15.56],
          [32.56, 15.55],
          [32.55, 15.56],
          [32.55, 15.55],
        ],
      ],
    };
    const res = validateBoundaryGeoJson(bowtie, 4326);
    assert.equal(res.isValid, false);
    assert.match(res.validationReason ?? '', /Self-intersection/);
    assert.equal(res.rawGeoJson, JSON.stringify(bowtie));
  });

  it('rejects out-of-range coordinates, unclosed rings, and wrong geometry types', () => {
    assert.throws(
      () =>
        validateBoundaryGeoJson({
          type: 'Point',
          coordinates: [32.55, 15.55],
        }),
      /Polygon.*MultiPolygon/,
    );
    assert.throws(
      () =>
        validateBoundaryGeoJson({
          type: 'Polygon',
          coordinates: [
            [
              [32.55, 15.55],
              [32.56, 15.55],
              [32.56, 15.56],
              [32.55, 15.56],
            ],
          ],
        }),
      /closed/,
    );
    assert.throws(
      () =>
        validateAffectedAreaGeoJson({
          type: 'Point',
          coordinates: [200, 15.55],
        }),
      /\[-180, 180\]/,
    );
    assert.throws(
      () =>
        validateAffectedAreaGeoJson({
          type: 'LineString',
          coordinates: [
            [32.55, 15.55],
            [32.56, 15.56],
          ],
        }),
      /Point.*Polygon.*MultiPolygon/,
    );
  });

  it('never auto-promotes approximate accuracy or manual/estimated sources to EXACT', () => {
    assert.equal(suggestLocationQualityFromAccuracy(null), 'APPROXIMATE_ONLY');
    assert.equal(suggestLocationQualityFromAccuracy(8), 'GOOD_APPROXIMATE');
    assert.equal(suggestLocationQualityFromAccuracy(20), 'WEAK_APPROXIMATE');
    assert.equal(suggestLocationQualityFromAccuracy(50), 'APPROXIMATE_ONLY');

    assert.throws(
      () => enforceQualityIntegrity({ declaredQuality: 'EXACT', source: 'ESTIMATED' }),
      /ESTIMATED/,
    );
    assert.throws(
      () => enforceQualityIntegrity({ declaredQuality: 'EXACT', source: 'MANUAL_DRAW' }),
      /MANUAL_DRAW/,
    );
    assert.throws(
      () => enforceQualityIntegrity({ declaredQuality: 'EXACT', gpsAccuracyMeters: 18 }),
      /18m/,
    );
    assert.doesNotThrow(() =>
      enforceQualityIntegrity({ declaredQuality: 'WEAK_APPROXIMATE', gpsAccuracyMeters: 18 }),
    );
  });

  it('warns on coordinates outside Sudan without hard-rejecting', () => {
    const res = validateAffectedAreaGeoJson({
      type: 'Point',
      coordinates: [10.0, 48.0],
    });
    assert.equal(res.isValid, true);
    assert.ok(res.warnings.some((w) => /Sudan/i.test(w)));
  });

  it('computes realistic geodesic distance and name similarity', () => {
    const d = haversineDistanceMeters(15.55, 32.55, 15.5509, 32.55);
    assert.ok(d > 90 && d < 110);
    assert.ok(computeNameSimilarity('Al-Gezira Plot A1', 'Al Gezira Plot A1') > 0.85);
    assert.ok(computeNameSimilarity('Dongola North', 'Kassala South') < 0.35);
  });
});

describe('Phase B4 PostgreSQL/PostGIS SQL migration & repository contract (offline)', () => {
  it('migration defines PostGIS extension, spatial GIST indexes, exact enums, and immutable triggers', () => {
    const sqlPath = path.resolve(process.cwd(), 'db/migrations/0001_phase_b4_geospatial_domain.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    assert.match(sql, /CREATE EXTENSION IF NOT EXISTS postgis;/i);
    assert.match(sql, /WEAK_APPROXIMATE/);
    assert.doesNotMatch(sql, /POOR_APPROXIMATE/);
    assert.match(sql, /geometry\(Geometry,\s*4326\)/i);
    assert.match(sql, /'POLYGON',\s*'MULTIPOLYGON'/);
    assert.match(sql, /USING GIST/i);
    assert.match(sql, /CONSTRAINT visits_visit_farm_uniq UNIQUE \(visit_id, farm_id\)/i);
    assert.match(sql, /prevent_visit_mutation/);
    assert.match(sql, /prevent_boundary_history_mutation/);
    assert.match(sql, /ON DELETE RESTRICT/i);
    assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_farms_short_code ON farms/i);
    assert.match(sql, /short_code\s+TEXT\s+NOT\s+NULL,/i);
    assert.doesNotMatch(sql, /CREATE UNIQUE INDEX[^;]*short_code/i);
    assert.doesNotMatch(sql, /UNIQUE\s*\(\s*short_code\s*\)/i);
  });

  it('PostgresDomainStore binds parameters for PostGIS ST_GeomFromGeoJSON & ST_DWithin queries', async () => {
    const calls: Array<{ sql: string; params: readonly unknown[] | undefined }> = [];
    const mockDb: SqlExecutor = {
      async query<T>(sql: string, params?: readonly unknown[]): Promise<SqlQueryResult<T>> {
        calls.push({ sql, params });
        if (sql.includes('next_version')) {
          return { rows: [{ next_version: 2 }] as T[], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO farm_boundaries')) {
          return {
            rows: [
              {
                boundary_id: params?.[0],
                farm_id: params?.[1],
                version_number: params?.[2],
                label: params?.[3],
                geometry_type: params?.[5],
                raw_geojson: params?.[4],
                srid: 4326,
                is_geometry_valid: true,
                geometry_validation_reason: null,
                server_area_hectares: 120.5,
                server_centroid_lat: 15.555,
                server_centroid_lon: 32.555,
                client_area_hectares: null,
                client_centroid_lat: null,
                client_centroid_lon: null,
                boundary_source: params?.[9],
                boundary_quality: params?.[10],
                captured_at: params?.[11],
                notes: null,
                is_current: true,
                installation_id: null,
                created_at: new Date().toISOString(),
                server_received_at: new Date().toISOString(),
                created_by_user_id: params?.[15],
              },
            ] as T[],
            rowCount: 1,
          };
        }
        if (sql.includes('ST_DWithin')) {
          return { rows: [] as T[], rowCount: 0 };
        }
        return { rows: [] as T[], rowCount: 0 };
      },
    };

    const pgStore = new PostgresDomainStore(mockDb);
    const created = await pgStore.createBoundaryVersion({
      boundaryId: '01900000-0000-7000-8000-000000000010',
      farmId: '01900000-0000-7000-8000-000000000001',
      label: 'Season 2026',
      geometryType: 'POLYGON',
      rawGeoJson: JSON.stringify(VALID_SQUARE_POLYGON),
      srid: 4326,
      isGeometryValid: true,
      geometryValidationReason: null,
      serverAreaHectares: 120.5,
      serverCentroidLat: 15.555,
      serverCentroidLon: 32.555,
      clientAreaHectares: null,
      clientCentroidLat: null,
      clientCentroidLon: null,
      boundarySource: 'GPS_WALK',
      boundaryQuality: 'GOOD_APPROXIMATE',
      capturedAt: '2026-11-10T08:00:00.000Z',
      notes: null,
      isCurrent: true,
      installationId: null,
      createdAt: '2026-11-10T08:00:00.000Z',
      serverReceivedAt: '2026-11-10T08:00:00.000Z',
      createdByUserId: '01900000-0000-7000-8000-000000000099',
    });

    assert.equal(created.versionNumber, 2);
    assert.ok(calls.some((c) => c.sql.includes('BEGIN')));
    assert.ok(calls.some((c) => c.sql.includes('FOR UPDATE')));
    assert.ok(calls.some((c) => c.sql.includes('is_current = FALSE')));
    assert.ok(calls.some((c) => c.sql.includes('ST_GeomFromGeoJSON($5)')));
    assert.ok(calls.some((c) => c.sql.includes('COMMIT')));

    await pgStore.findDuplicateFarmCandidates({
      latitude: 15.55,
      longitude: 32.55,
      radiusMeters: 300,
      farmNameOrCode: 'Al Gezira Plot 1',
    });
    const dupCall = calls.find((c) => c.sql.includes('ST_DWithin'));
    assert.ok(dupCall);
    assert.equal(dupCall.params?.[0], 15.55);
    assert.equal(dupCall.params?.[1], 32.55);
    assert.equal(dupCall.params?.[4], 300);
  });
});
