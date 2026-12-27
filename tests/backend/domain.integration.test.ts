import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp, type AppDependencies } from '../../server/app.ts';

interface ApiResponse {
  status: number;
  body: Record<string, unknown>;
}

const VALID_POLYGON = {
  type: 'Polygon',
  coordinates: [
    [
      [32.55, 15.55],
      [32.552, 15.55],
      [32.552, 15.552],
      [32.55, 15.552],
      [32.55, 15.55],
    ],
  ],
};

const VALID_MULTIPOLYGON = {
  type: 'MultiPolygon',
  coordinates: [
    VALID_POLYGON.coordinates,
    [
      [
        [32.554, 15.55],
        [32.556, 15.55],
        [32.556, 15.552],
        [32.554, 15.552],
        [32.554, 15.55],
      ],
    ],
  ],
};

describe('Phase B4 HTTP Integration — Farms, Boundaries, Visits, Symptoms, Affected Areas', () => {
  let deps: AppDependencies;
  let server: http.Server;
  let baseUrl = '';

  let adminToken = '';
  let repAToken = '';
  let repAId = '';
  let repBToken = '';
  let expertAssignedToken = '';
  let expertAssignedId = '';
  let expertUnassignedToken = '';

  async function req(
    method: string,
    path: string,
    options?: { token?: string; body?: unknown; headers?: Record<string, string> },
  ): Promise<ApiResponse> {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(options?.token ? { authorization: `Bearer ${options.token}` } : {}),
        ...(options?.headers ?? {}),
      },
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    return { status: res.status, body };
  }

  before(async () => {
    deps = createApp({
      config: {
        jwtAccessSecret: 'test-phase-b4-secret-key-with-sufficient-entropy-123456',
        accessTokenTtlSeconds: 900,
      },
    });
    server = deps.app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Bootstrap admin and login
    const boot = await req('POST', '/api/v1/auth/bootstrap-admin', {
      body: {
        email: 'admin@agritech.sd',
        fullName: 'System Admin',
        password: 'AdminStrongPassword!2026',
      },
    });
    assert.equal(boot.status, 201);
    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: {
        email: 'admin@agritech.sd',
        password: 'AdminStrongPassword!2026',
      },
    });
    adminToken = adminLogin.body.accessToken as string;

    async function createAndLogin(email: string, fullName: string, role: string, states: string[] = []) {
      const created = await req('POST', '/api/v1/admin/users', {
        token: adminToken,
        body: {
          email,
          fullName,
          role,
          password: 'FieldUserStrong!2026',
          status: 'ACTIVE',
          assignedStates: states,
        },
      });
      assert.equal(created.status, 201);
      const user = created.body.user as { userId: string };
      const login = await req('POST', '/api/v1/auth/login', {
        body: { email, password: 'FieldUserStrong!2026' },
      });
      assert.equal(login.status, 200);
      return { userId: user.userId, token: login.body.accessToken as string };
    }

    const repA = await createAndLogin('repa@agritech.sd', 'Rep Alpha', 'FIELD_REPRESENTATIVE');
    repAId = repA.userId;
    repAToken = repA.token;

    const repB = await createAndLogin('repb@agritech.sd', 'Rep Beta', 'FIELD_REPRESENTATIVE');
    repBToken = repB.token;

    const expAssigned = await createAndLogin(
      'expert1@agritech.sd',
      'Dr. Assigned',
      'AGRICULTURAL_EXPERT',
    );
    expertAssignedId = expAssigned.userId;
    expertAssignedToken = expAssigned.token;

    const expUnassigned = await createAndLogin(
      'expert2@agritech.sd',
      'Dr. Unassigned',
      'AGRICULTURAL_EXPERT',
    );
    expertUnassignedToken = expUnassigned.token;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it('creates farms with server-derived ownership, masks PII for experts, and detects duplicates without auto-merge', async () => {
    // Rep A attempts to spoof ownerUserId & diagnosisSummaryStatus -> must be ignored
    const f1Res = await req('POST', '/api/v1/farms', {
      token: repAToken,
      body: {
        farmNameOrCode: 'Gezira North Block 1',
        farmerReference: 'Farmer-Ahmed-001',
        state: 'Gezira',
        locality: 'Wad Madani',
        areaName: 'Sector A',
        latitude: 15.551,
        longitude: 32.551,
        gpsAccuracyMeters: 18,
        cropType: 'Potato',
        potatoVariety: 'Spunta',
        plantingDate: '2026-10-01T00:00:00.000Z',
        plantingDatePrecision: 'MONTH_ONLY',
        plantingDateSource: 'FARMER_REPORT',
        farmAreaHectares: 4.2,
        ownerUserId: '01900000-0000-7000-8000-000000009999',
        diagnosisSummaryStatus: 'CONFIRMED',
      },
    });
    assert.equal(f1Res.status, 201);
    const f1 = f1Res.body.farm as Record<string, unknown>;
    assert.equal(f1.ownerUserId, repAId);
    assert.equal(f1.diagnosisSummaryStatus, 'UNEXAMINED');
    assert.equal(f1.locationQuality, 'WEAK_APPROXIMATE');
    assert.equal(f1.farmerReference, 'Farmer-Ahmed-001');
    assert.equal(f1.farmerReferenceMasked, false);

    const farm1Id = f1.farmId as string;

    // Assign expert 1 via Phase B3 admin endpoint
    const assignRes = await req('POST', '/api/v1/admin/assignments/expert', {
      token: adminToken,
      body: { farmId: farm1Id, expertUserId: expertAssignedId },
    });
    assert.equal(assignRes.status, 200);

    // Rep B cannot read Rep A's farm
    const repBDenied = await req('GET', `/api/v1/farms/${farm1Id}`, { token: repBToken });
    assert.equal(repBDenied.status, 403);

    // Unassigned expert cannot read Rep A's farm
    const unassignedDenied = await req('GET', `/api/v1/farms/${farm1Id}`, {
      token: expertUnassignedToken,
    });
    assert.equal(unassignedDenied.status, 403);

    // Assigned expert reads farm with masked farmerReference
    const expertRead = await req('GET', `/api/v1/farms/${farm1Id}`, {
      token: expertAssignedToken,
    });
    assert.equal(expertRead.status, 200);
    const expertFarm = expertRead.body.farm as Record<string, unknown>;
    assert.equal(expertFarm.farmerReferenceMasked, true);
    assert.notEqual(expertFarm.farmerReference, 'Farmer-Ahmed-001');

    // Create a second nearby farm (same UUID preserved, never auto-merged)
    const f2Res = await req('POST', '/api/v1/farms', {
      token: repAToken,
      body: {
        farmNameOrCode: 'Gezira North Block 01',
        state: 'Gezira',
        locality: 'Wad Madani',
        latitude: 15.5515,
        longitude: 32.5512,
        gpsAccuracyMeters: 9,
      },
    });
    assert.equal(f2Res.status, 201);
    const farm2Id = (f2Res.body.farm as { farmId: string }).farmId;
    assert.notEqual(farm1Id, farm2Id);

    // Duplicate detection returns candidate with autoMerged=false
    const dupRes = await req('GET', `/api/v1/farms/${farm2Id}/duplicates?radiusMeters=300`, {
      token: repAToken,
    });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.body.autoMerged, false);
    const candidates = dupRes.body.candidates as Array<Record<string, unknown>>;
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].farmId, farm1Id);
    assert.equal(candidates[0].autoMerged, false);

    // Rep B cannot enumerate Rep A's farms via duplicate-candidates search
    const repBDup = await req('POST', '/api/v1/farms/duplicate-candidates', {
      token: repBToken,
      body: { latitude: 15.551, longitude: 32.551, radiusMeters: 500 },
    });
    assert.equal(repBDup.status, 200);
    assert.equal((repBDup.body.candidates as unknown[]).length, 0);
  });

  it('preserves multiple boundary versions, raw GeoJSON, and rejects quality promotion', async () => {
    const farmRes = await req('POST', '/api/v1/farms', {
      token: repAToken,
      body: { farmNameOrCode: 'Boundary Test Farm', state: 'River Nile', locality: 'Atbara' },
    });
    const farmId = (farmRes.body.farm as { farmId: string }).farmId;

    // Reject approximate source claiming EXACT
    const badQuality = await req('POST', `/api/v1/farms/${farmId}/boundaries`, {
      token: repAToken,
      body: {
        geometry: VALID_POLYGON,
        boundarySource: 'ESTIMATED',
        boundaryQuality: 'EXACT',
        capturedAt: '2026-11-01T08:00:00.000Z',
      },
    });
    assert.equal(badQuality.status, 400);

    // v1 Polygon
    const v1Res = await req('POST', `/api/v1/farms/${farmId}/boundaries`, {
      token: repAToken,
      body: {
        label: 'Initial walk',
        geometry: JSON.stringify(VALID_POLYGON),
        srid: 4326,
        boundarySource: 'GPS_WALK',
        boundaryQuality: 'GOOD_APPROXIMATE',
        capturedAt: '2026-11-01T08:00:00.000Z',
      },
    });
    assert.equal(v1Res.status, 201);
    const v1 = v1Res.body.boundary as Record<string, unknown>;
    assert.equal(v1.versionNumber, 1);
    assert.equal(v1.isCurrent, true);
    assert.equal(v1.rawGeoJson, JSON.stringify(VALID_POLYGON));

    // v2 MultiPolygon
    const v2Res = await req('POST', `/api/v1/farms/${farmId}/boundaries`, {
      token: repAToken,
      body: {
        label: 'Two-parcel update',
        geometry: VALID_MULTIPOLYGON,
        srid: 4326,
        boundarySource: 'IMPORTED_GEOJSON',
        boundaryQuality: 'WEAK_APPROXIMATE',
        capturedAt: '2026-11-05T08:00:00.000Z',
      },
    });
    assert.equal(v2Res.status, 201);
    const v2 = v2Res.body.boundary as Record<string, unknown>;
    assert.equal(v2.versionNumber, 2);
    assert.equal(v2.geometryType, 'MULTIPOLYGON');
    assert.equal(v2.isCurrent, true);

    // History retains both versions and demotes v1
    const listRes = await req('GET', `/api/v1/farms/${farmId}/boundaries`, {
      token: repAToken,
    });
    assert.equal(listRes.status, 200);
    const items = listRes.body.items as Array<Record<string, unknown>>;
    assert.equal(items.length, 2);
    assert.equal(items[0].versionNumber, 2);
    assert.equal(items[0].isCurrent, true);
    assert.equal(items[1].versionNumber, 1);
    assert.equal(items[1].isCurrent, false);
  });

  it('enforces immutable visits, idempotent replay, symptoms, and multiple affected areas per visit', async () => {
    const farmRes = await req('POST', '/api/v1/farms', {
      token: repAToken,
      body: { farmNameOrCode: 'Visit History Farm', state: 'Gezira', locality: 'Hasaheisa' },
    });
    const farmId = (farmRes.body.farm as { farmId: string }).farmId;

    const visit1Id = '01900000-0000-7000-8000-000000001001';
    const v1Res = await req('POST', `/api/v1/farms/${farmId}/visits`, {
      token: repAToken,
      headers: { 'idempotency-key': 'visit-key-1' },
      body: {
        visitId: visit1Id,
        visitedAt: '2026-11-10T09:00:00.000Z',
        latitude: 15.551,
        longitude: 32.551,
        gpsAccuracyMeters: 25,
        growthStage: 'VEGETATIVE',
        symptomStatus: 'SYMPTOMS_PRESENT',
        symptomSeverity: 'MODERATE',
        firstSymptomObservedAt: '2026-11-08T00:00:00.000Z',
        observationSource: 'DIRECT_FIELD_INSPECTION',
        fieldNotes: 'Dark lesions on lower leaves',
      },
    });
    assert.equal(v1Res.status, 201);
    const visit1 = v1Res.body.visit as Record<string, unknown>;
    assert.equal(visit1.locationQuality, 'WEAK_APPROXIMATE');
    assert.equal(visit1.firstSymptomObservedAt, '2026-11-08T00:00:00.000Z');
    assert.equal(visit1.visitedAt, '2026-11-10T09:00:00.000Z');

    // Idempotent retry replays existing visit
    const replayRes = await req('POST', `/api/v1/farms/${farmId}/visits`, {
      token: repAToken,
      headers: { 'idempotency-key': 'visit-key-1' },
      body: {
        visitedAt: '2026-11-10T09:00:00.000Z',
        growthStage: 'VEGETATIVE',
        symptomStatus: 'SYMPTOMS_PRESENT',
        observationSource: 'DIRECT_FIELD_INSPECTION',
      },
    });
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.body.replayed, true);

    // Attempting to overwrite same visitId returns 409 Conflict
    const overwriteAttempt = await req('POST', `/api/v1/farms/${farmId}/visits`, {
      token: repAToken,
      body: {
        visitId: visit1Id,
        visitedAt: '2026-11-12T09:00:00.000Z',
        growthStage: 'FLOWERING',
        symptomStatus: 'NO_SYMPTOMS_OBSERVED',
        observationSource: 'DIRECT_FIELD_INSPECTION',
      },
    });
    assert.equal(overwriteAttempt.status, 409);

    // PUT / PATCH / DELETE on visit are explicitly rejected
    assert.equal((await req('PUT', `/api/v1/visits/${visit1Id}`, { token: repAToken, body: {} })).status, 409);
    assert.equal((await req('PATCH', `/api/v1/visits/${visit1Id}`, { token: repAToken, body: {} })).status, 409);
    assert.equal((await req('DELETE', `/api/v1/visits/${visit1Id}`, { token: repAToken })).status, 405);

    // Second visit appends without touching visit 1
    const v2Res = await req('POST', `/api/v1/farms/${farmId}/visits`, {
      token: repAToken,
      body: {
        visitedAt: '2026-11-15T09:00:00.000Z',
        growthStage: 'FLOWERING',
        symptomStatus: 'SYMPTOMS_PRESENT',
        symptomSeverity: 'SEVERE',
        observationSource: 'DIRECT_FIELD_INSPECTION',
      },
    });
    assert.equal(v2Res.status, 201);
    const visitsList = await req('GET', `/api/v1/farms/${farmId}/visits`, { token: repAToken });
    assert.equal((visitsList.body.items as unknown[]).length, 2);

    // Add symptom to visit 1
    const symRes = await req('POST', `/api/v1/visits/${visit1Id}/symptoms`, {
      token: repAToken,
      body: {
        category: 'LEAF_SPOTS',
        affectedPart: 'LOWER_LEAVES',
        description: 'Concentric brown lesions with chlorotic halo',
        severity: 'MODERATE',
      },
    });
    assert.equal(symRes.status, 201);

    // Add two affected areas (Polygon + Point) to visit 1
    const aa1Res = await req('POST', `/api/v1/visits/${visit1Id}/affected-areas`, {
      token: repAToken,
      body: {
        areaType: 'DISEASE_FOCUS',
        geometry: VALID_POLYGON,
        srid: 4326,
        geometryQuality: 'GOOD_APPROXIMATE',
        capturedAt: '2026-11-10T09:15:00.000Z',
        notes: 'North-east corner patch',
      },
    });
    assert.equal(aa1Res.status, 201);

    const aa2Res = await req('POST', `/api/v1/visits/${visit1Id}/affected-areas`, {
      token: repAToken,
      body: {
        areaType: 'WATERLOGGING',
        geometry: { type: 'Point', coordinates: [32.5515, 15.5515] },
        srid: 4326,
        geometryQuality: 'WEAK_APPROXIMATE',
        capturedAt: '2026-11-10T09:20:00.000Z',
      },
    });
    assert.equal(aa2Res.status, 201);

    // Append-only review status transition allowed for admin, denied for rep
    const repStatusAttempt = await req('POST', `/api/v1/visits/${visit1Id}/review-status`, {
      token: repAToken,
      body: { status: 'REVIEWED' },
    });
    assert.equal(repStatusAttempt.status, 403);

    const adminStatus = await req('POST', `/api/v1/visits/${visit1Id}/review-status`, {
      token: adminToken,
      body: { status: 'UNDER_REVIEW', reason: 'Assigned to plant pathologist' },
    });
    assert.equal(adminStatus.status, 201);

    // Fetch full visit aggregate
    const detail = await req('GET', `/api/v1/visits/${visit1Id}`, { token: repAToken });
    assert.equal(detail.status, 200);
    assert.equal((detail.body.visit as Record<string, unknown>).reviewStatus, 'PENDING_EXPERT_REVIEW');
    assert.equal((detail.body.visit as Record<string, unknown>).currentReviewStatus, 'UNDER_REVIEW');
    assert.equal((detail.body.symptoms as unknown[]).length, 1);
    assert.equal((detail.body.affectedAreas as unknown[]).length, 2);
    assert.equal((detail.body.reviewStatusHistory as unknown[]).length, 2);
  });
});
