import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp, type AppDependencies } from '../../server/app.ts';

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

describe('Phase B7 HTTP Integration — Android Sync Contract, Idempotency & Conflict Resolution', () => {
  let deps: AppDependencies;
  let server: http.Server;
  let baseUrl = '';

  let adminToken = '';
  let repAToken = '';
  let repBToken = '';
  let expertToken = '';
  let expertId = '';

  const installId = '01900000-0000-4000-8000-00000000aaaa';

  async function req(
    method: string,
    path: string,
    options?: { token?: string; body?: unknown; headers?: Record<string, string> },
  ) {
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
    return {
      status: res.status,
      headers: res.headers,
      body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
    };
  }

  before(async () => {
    deps = createApp({
      config: {
        jwtAccessSecret: 'test-phase-b7-secret-key-with-sufficient-entropy-987654',
        accessTokenTtlSeconds: 900,
      },
      syncRateLimits: {
        windowMs: 60_000,
        maxRequests: 50,
      },
    });
    server = deps.app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await req('POST', '/api/v1/auth/bootstrap-admin', {
      body: {
        email: 'admin@agritech.sd',
        fullName: 'System Admin',
        password: 'AdminStrongPassword!2026',
      },
    });
    const adminLogin = await req('POST', '/api/v1/auth/login', {
      body: { email: 'admin@agritech.sd', password: 'AdminStrongPassword!2026' },
    });
    adminToken = adminLogin.body.accessToken as string;

    async function createUser(email: string, fullName: string, role: string) {
      const created = await req('POST', '/api/v1/admin/users', {
        token: adminToken,
        body: {
          email,
          fullName,
          role,
          password: 'UserStrongPass!2026',
          status: 'ACTIVE',
        },
      });
      const login = await req('POST', '/api/v1/auth/login', {
        body: { email, password: 'UserStrongPass!2026' },
      });
      return {
        userId: (created.body.user as { userId: string }).userId,
        token: login.body.accessToken as string,
      };
    }

    repAToken = (await createUser('repa@agritech.sd', 'Rep Alpha', 'FIELD_REPRESENTATIVE')).token;
    repBToken = (await createUser('repb@agritech.sd', 'Rep Beta', 'FIELD_REPRESENTATIVE')).token;
    const exp = await createUser('expert@agritech.sd', 'Dr. Expert', 'AGRICULTURAL_EXPERT');
    expertToken = exp.token;
    expertId = exp.userId;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it('replays identical Android pushes, rejects reused key with changed payload, and handles double/triple serialization', async () => {
    const farmId = '01900000-0000-7000-8000-000000002001';
    const queueId = '01900000-0000-7000-8000-000000003001';
    const farmPayload = {
      farmId,
      farmNameOrCode: 'Gezira Sync Farm',
      farmerNameOrIdentifier: 'Farmer-01',
      state: 'Gezira',
      locality: 'Wad Madani',
      areaName: 'Block 3',
      latitude: 15.551,
      longitude: 32.551,
      gpsAccuracyMeters: 10,
      locationQuality: 'GOOD_APPROXIMATE',
      locationCapturedAtEpochMs: 1735100000000,
      registeredAtEpochMs: 1735100000000,
      registeredByName: 'Rep Alpha',
      farmAreaHectares: 3.5,
      cropType: 'Potato',
      potatoVariety: 'Spunta',
      plantingDateEpochMs: 1730000000000,
      plantingDatePrecision: 'MONTH_ONLY',
      plantingDateSource: 'FARMER_REPORT',
      notes: 'Initial registration',
      diagnosisSummaryStatus: 'CONFIRMED', // Must be ignored by server!
    };

    const push1 = await req('POST', '/api/v1/field/sync/push', {
      token: repAToken,
      headers: { 'idempotency-key': queueId },
      body: {
        queueId,
        entityType: 'FARM',
        entityId: farmId,
        operation: 'CREATE_FARM',
        installationId: installId,
        payloadJson: JSON.stringify(farmPayload),
        sentAtEpochMs: 1735100001000,
      },
    });
    assert.equal(push1.status, 200);
    assert.equal(push1.body.accepted, true);
    assert.equal(push1.body.replayed, false);
    assert.equal(push1.body.remoteRef, `farm://${farmId}`);

    // Replayed identical request with DIFFERENT JSON key order -> safe replay!
    const reorderedPayload = Object.fromEntries(
      Object.entries(farmPayload).reverse(),
    );
    const replay = await req('POST', '/api/v1/field/sync/push', {
      token: repAToken,
      headers: { 'idempotency-key': queueId },
      body: {
        queueId,
        entityType: 'FARM',
        entityId: farmId,
        operation: 'CREATE_FARM',
        installationId: installId,
        payloadJson: JSON.stringify(reorderedPayload),
        sentAtEpochMs: 1735100002000,
      },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.accepted, true);
    assert.equal(replay.body.replayed, true);
    assert.equal(replay.body.remoteRef, `farm://${farmId}`);

    // Reused key with CHANGED payload -> 409 + accepted: false
    const changed = await req('POST', '/api/v1/field/sync/push', {
      token: repAToken,
      headers: { 'idempotency-key': queueId },
      body: {
        queueId,
        entityType: 'FARM',
        entityId: farmId,
        operation: 'CREATE_FARM',
        installationId: installId,
        payloadJson: JSON.stringify({ ...farmPayload, farmNameOrCode: 'TAMPERED NAME' }),
        sentAtEpochMs: 1735100003000,
      },
    });
    assert.equal(changed.status, 409);
    assert.equal(changed.body.accepted, false);

    // Triple-serialized GeoJSON boundary inside payloadJson string
    const boundaryId = '01900000-0000-7000-8000-000000002002';
    const boundaryPush = await req('POST', '/api/v1/field/sync/push', {
      token: repAToken,
      body: {
        queueId: '01900000-0000-7000-8000-000000003002',
        entityType: 'FARM_BOUNDARY',
        entityId: boundaryId,
        operation: 'CREATE_FARM_BOUNDARY',
        installationId: installId,
        payloadJson: JSON.stringify({
          boundaryId,
          farmId,
          label: 'Outer fence',
          geometryGeoJson: JSON.stringify(VALID_POLYGON),
          source: 'GPS_WALK',
          quality: 'GOOD_APPROXIMATE',
          createdAtEpochMs: 1735100010000,
        }),
        sentAtEpochMs: 1735100011000,
      },
    });
    assert.equal(boundaryPush.status, 200);
    assert.equal(boundaryPush.body.accepted, true);

    // Verify server kept diagnosisSummaryStatus UNEXAMINED despite client sending CONFIRMED
    const farmRead = await req('GET', `/api/v1/farms/${farmId}`, { token: repAToken });
    assert.equal(
      (farmRead.body.farm as Record<string, unknown>).diagnosisSummaryStatus,
      'UNEXAMINED',
    );
  });

  it('rejects out-of-order missing parents, media ops on push endpoint, and handles batch 207 Multi-Status', async () => {
    const missingFarmId = '01900000-0000-7000-8000-000000009991';
    const orphanVisitId = '01900000-0000-7000-8000-000000002010';
    const orphanPush = await req('POST', '/api/v1/field/sync/push', {
      token: repAToken,
      body: {
        queueId: '01900000-0000-7000-8000-000000003010',
        entityType: 'VISIT',
        entityId: orphanVisitId,
        operation: 'CREATE_VISIT',
        installationId: installId,
        payloadJson: JSON.stringify({
          visitId: orphanVisitId,
          farmId: missingFarmId,
          visitedAtEpochMs: 1735100020000,
          growthStage: 'VEGETATIVE',
          symptomStatus: 'UNCERTAIN',
        }),
        sentAtEpochMs: 1735100020000,
      },
    });
    assert.equal(orphanPush.status, 404);
    assert.equal(orphanPush.body.accepted, false);

    // Media upload op sent to push endpoint must be rejected clearly
    const mediaMismatch = await req('POST', '/api/v1/field/sync/push', {
      token: repAToken,
      body: {
        queueId: '01900000-0000-7000-8000-000000003011',
        entityType: 'VISIT_PHOTO',
        entityId: '01900000-0000-7000-8000-000000002011',
        operation: 'UPLOAD_VISIT_PHOTO',
        installationId: installId,
        payloadJson: '{}',
        sentAtEpochMs: 1735100020000,
      },
    });
    assert.equal(mediaMismatch.status, 400);
    assert.equal(mediaMismatch.body.accepted, false);

    // Mixed batch returns 207 with per-item accepted: true / false
    const farmId = '01900000-0000-7000-8000-000000002001';
    const validVisitId = '01900000-0000-7000-8000-000000002012';
    const batch = await req('POST', '/api/v1/field/sync/push/batch', {
      token: repAToken,
      body: {
        operations: [
          {
            queueId: '01900000-0000-7000-8000-000000003012',
            entityType: 'VISIT',
            entityId: validVisitId,
            operation: 'CREATE_VISIT',
            installationId: installId,
            payloadJson: JSON.stringify({
              visitId: validVisitId,
              farmId,
              visitedAtEpochMs: 1735100030000,
              growthStage: 'VEGETATIVE',
              symptomStatus: 'SYMPTOMS_PRESENT',
            }),
            sentAtEpochMs: 1735100030000,
          },
          {
            queueId: '01900000-0000-7000-8000-000000003013',
            entityType: 'TREATMENT_FOLLOWUP',
            entityId: '01900000-0000-7000-8000-000000002013',
            operation: 'CREATE_TREATMENT_FOLLOWUP',
            installationId: installId,
            payloadJson: JSON.stringify({
              treatmentId: '01900000-0000-7000-8000-000000009999',
              outcome: 'NO_CHANGE',
            }),
            sentAtEpochMs: 1735100031000,
          },
        ],
      },
    });
    assert.equal(batch.status, 207);
    assert.equal(batch.body.allAccepted, false);
    const results = batch.body.results as Array<Record<string, unknown>>;
    assert.equal(results[0].accepted, true);
    assert.equal(results[1].accepted, false);
    assert.equal(results[1].httpStatus, 404);
  });

  it('enforces optimistic concurrency on farm updates and blocks blind overwrites on immutable visits', async () => {
    const farmId = '01900000-0000-7000-8000-000000002001';
    const visitId = '01900000-0000-7000-8000-000000002012';

    // Farm update with stale expectedVersion=99 -> 409 conflict
    const staleFarm = await req('POST', '/api/v1/field/sync/push', {
      token: repAToken,
      body: {
        queueId: '01900000-0000-7000-8000-000000003020',
        entityType: 'FARM',
        entityId: farmId,
        operation: 'UPDATE_FARM',
        installationId: installId,
        expectedVersion: 99,
        payloadJson: JSON.stringify({ farmId, notes: 'Stale overwrite attempt' }),
        sentAtEpochMs: 1735100040000,
      },
    });
    assert.equal(staleFarm.status, 409);
    assert.equal(staleFarm.body.accepted, false);

    // Valid farm update with expectedVersion=1 -> succeeds and bumps to 2
    const goodFarm = await req('POST', '/api/v1/field/sync/push', {
      token: repAToken,
      body: {
        queueId: '01900000-0000-7000-8000-000000003021',
        entityType: 'FARM',
        entityId: farmId,
        operation: 'UPDATE_FARM',
        installationId: installId,
        expectedVersion: 1,
        payloadJson: JSON.stringify({ farmId, notes: 'Fresh update' }),
        sentAtEpochMs: 1735100041000,
      },
    });
    assert.equal(goodFarm.status, 200);
    assert.equal(goodFarm.body.version, 2);

    // Attempting to overwrite visit scientific observation -> 409 Conflict
    const overwriteVisit = await req('POST', '/api/v1/field/sync/push', {
      token: repAToken,
      body: {
        queueId: '01900000-0000-7000-8000-000000003022',
        entityType: 'VISIT',
        entityId: visitId,
        operation: 'UPDATE_VISIT',
        installationId: installId,
        payloadJson: JSON.stringify({
          visitId,
          farmId,
          symptomStatus: 'NO_SYMPTOMS_OBSERVED',
        }),
        sentAtEpochMs: 1735100042000,
      },
    });
    assert.equal(overwriteVisit.status, 409);
    assert.equal(overwriteVisit.body.accepted, false);

    // Safe non-scientific workflow transition (PENDING_SYNC) succeeds via append-only event
    const workflowVisit = await req('POST', '/api/v1/field/sync/push', {
      token: repAToken,
      body: {
        queueId: '01900000-0000-7000-8000-000000003023',
        entityType: 'VISIT',
        entityId: visitId,
        operation: 'UPDATE_VISIT',
        installationId: installId,
        payloadJson: JSON.stringify({
          visitId,
          farmId,
          expertReviewStatus: 'PENDING_SYNC',
        }),
        sentAtEpochMs: 1735100043000,
      },
    });
    assert.equal(workflowVisit.status, 200);
    assert.equal(workflowVisit.body.accepted, true);

    // Admin can inspect logged conflicts
    const conflictsRes = await req('GET', '/api/v1/admin/sync/conflicts', {
      token: adminToken,
    });
    assert.equal(conflictsRes.status, 200);
    assert.ok((conflictsRes.body.items as unknown[]).length >= 3);
  });

  it('supports cursor-based pull pagination, recovery checkpoints, tombstones, and scoped authorization', async () => {
    const farmId = '01900000-0000-7000-8000-000000002001';
    const visitId = '01900000-0000-7000-8000-000000002012';

    await req('POST', '/api/v1/admin/assignments/expert', {
      token: adminToken,
      body: { farmId, expertUserId: expertId },
    });

    // Publish 2 diagnoses + 1 tombstone into the monotonic change feed
    await deps.syncService.publishDiagnosisToFeed({
      diagnosisId: '01900000-0000-7000-8000-000000004001',
      farmId,
      visitId,
      actorUserId: expertId,
      payload: { diagnosisId: '01900000-0000-7000-8000-000000004001', farmId, visitId, diagnosisStatus: 'SUSPECTED' },
    });
    await deps.syncService.publishDiagnosisToFeed({
      diagnosisId: '01900000-0000-7000-8000-000000004002',
      farmId,
      visitId,
      actorUserId: expertId,
      payload: { diagnosisId: '01900000-0000-7000-8000-000000004002', farmId, visitId, diagnosisStatus: 'CONFIRMED' },
    });
    await req('POST', '/api/v1/admin/sync/tombstones', {
      token: adminToken,
      body: {
        entityType: 'DIAGNOSIS',
        entityId: '01900000-0000-7000-8000-000000004001',
        farmId,
        reason: 'Superseded by confirmed diagnosis',
      },
    });

    // Page 1 (limit=2) returns 2 diagnoses + hasMore=true
    const page1 = await req(
      'GET',
      `/api/v1/field/reviews/pull?installationId=${installId}&limit=2`,
      { token: repAToken },
    );
    assert.equal(page1.status, 200);
    assert.equal(page1.body.hasMore, true);
    assert.equal((page1.body.diagnoses as unknown[]).length, 2);
    const cursor1 = page1.body.nextCursor as string;
    assert.ok(cursor1);

    // Rep B cannot steal Rep A's pull cursor
    const stolenCursor = await req(
      'GET',
      `/api/v1/sync/pull?cursor=${encodeURIComponent(cursor1)}`,
      { token: repBToken },
    );
    assert.equal(stolenCursor.status, 403);

    // Checkpoint persisted for recovery after interruption
    const checkpoint = await req('GET', `/api/v1/sync/checkpoints/${installId}`, {
      token: repAToken,
    });
    assert.equal(checkpoint.status, 200);
    assert.equal(
      (checkpoint.body.checkpoint as { lastCursor: string }).lastCursor,
      cursor1,
    );

    // Page 2 resumes from cursor1 and receives tombstone with hasMore=false
    const page2 = await req(
      'GET',
      `/api/v1/field/reviews/pull?installationId=${installId}&cursor=${encodeURIComponent(cursor1)}&limit=2`,
      { token: repAToken },
    );
    assert.equal(page2.status, 200);
    assert.equal(page2.body.hasMore, false);
    assert.equal((page2.body.tombstones as unknown[]).length, 1);

    // Expert cannot mutate farm via push (RBAC preserved)
    const expertFarmAttempt = await req('POST', '/api/v1/field/sync/push', {
      token: expertToken,
      body: {
        queueId: '01900000-0000-7000-8000-000000003099',
        entityType: 'FARM',
        entityId: '01900000-0000-7000-8000-000000002099',
        operation: 'CREATE_FARM',
        installationId: installId,
        payloadJson: JSON.stringify({
          farmNameOrCode: 'Illegal Expert Farm',
          state: 'Gezira',
          locality: 'Wad Madani',
        }),
        sentAtEpochMs: 1735100099000,
      },
    });
    assert.equal(expertFarmAttempt.status, 403);
    assert.equal(expertFarmAttempt.body.accepted, false);
  });
});
