import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp, type AppDependencies } from '../../server/app.ts';
import { sha256Hex } from '../../server/media/validation.ts';

function makeJpeg(extraPayload: string): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
    Buffer.from(extraPayload, 'utf8'),
    Buffer.from([0xff, 0xd9]),
  ]);
}

const SAMPLE_PDF = Buffer.from(
  '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n',
  'ascii',
);

describe('Phase B5 HTTP Integration — Media Storage & Upload Integrity', () => {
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

  let farmId = '';
  let visitId = '';

  async function jsonReq(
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

  async function binaryReq(
    method: string,
    path: string,
    bytes: Buffer,
    headers: Record<string, string>,
  ) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: new Uint8Array(bytes),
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
        jwtAccessSecret: 'test-phase-b5-secret-key-with-sufficient-entropy-abcdef',
        accessTokenTtlSeconds: 900,
      },
      mediaConfig: {
        bucketName: 'agritech-test-bucket',
        maxImageBytes: 2048,
        maxDocumentBytes: 4096,
        maxPartBytes: 1024,
        extraCategories: [
          {
            categoryCode: 'SOIL_SAMPLE_PHOTO',
            displayName: 'Soil Sample Photo',
            allowedMimeTypes: ['image/jpeg', 'image/png'],
            maxFileSizeBytes: 2048,
            requiresVisit: false,
            requiresReviewRequest: false,
            requiresFollowUp: false,
            isActive: true,
          },
        ],
      },
    });
    server = deps.app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    await jsonReq('POST', '/api/v1/auth/bootstrap-admin', {
      body: {
        email: 'admin@agritech.sd',
        fullName: 'System Admin',
        password: 'AdminStrongPassword!2026',
      },
    });
    const adminLogin = await jsonReq('POST', '/api/v1/auth/login', {
      body: { email: 'admin@agritech.sd', password: 'AdminStrongPassword!2026' },
    });
    adminToken = adminLogin.body.accessToken as string;

    async function createUser(email: string, fullName: string, role: string) {
      const created = await jsonReq('POST', '/api/v1/admin/users', {
        token: adminToken,
        body: {
          email,
          fullName,
          role,
          password: 'UserStrongPass!2026',
          status: 'ACTIVE',
        },
      });
      const login = await jsonReq('POST', '/api/v1/auth/login', {
        body: { email, password: 'UserStrongPass!2026' },
      });
      return {
        userId: (created.body.user as { userId: string }).userId,
        token: login.body.accessToken as string,
      };
    }

    const repA = await createUser('repa@agritech.sd', 'Rep Alpha', 'FIELD_REPRESENTATIVE');
    repAId = repA.userId;
    repAToken = repA.token;

    const repB = await createUser('repb@agritech.sd', 'Rep Beta', 'FIELD_REPRESENTATIVE');
    repBToken = repB.token;

    const exp1 = await createUser('exp1@agritech.sd', 'Expert One', 'AGRICULTURAL_EXPERT');
    expertAssignedId = exp1.userId;
    expertAssignedToken = exp1.token;

    const exp2 = await createUser('exp2@agritech.sd', 'Expert Two', 'AGRICULTURAL_EXPERT');
    expertUnassignedToken = exp2.token;

    const farmRes = await jsonReq('POST', '/api/v1/farms', {
      token: repAToken,
      body: { farmNameOrCode: 'Media Test Farm', state: 'Gezira', locality: 'Wad Madani' },
    });
    farmId = (farmRes.body.farm as { farmId: string }).farmId;

    await jsonReq('POST', '/api/v1/admin/assignments/expert', {
      token: adminToken,
      body: { farmId, expertUserId: expertAssignedId },
    });

    const visitRes = await jsonReq('POST', `/api/v1/farms/${farmId}/visits`, {
      token: repAToken,
      body: {
        visitedAt: '2026-12-20T08:00:00.000Z',
        growthStage: 'TUBER_BULKING',
        symptomStatus: 'SYMPTOMS_PRESENT',
        observationSource: 'DIRECT_FIELD_INSPECTION',
      },
    });
    visitId = (visitRes.body.visit as { visitId: string }).visitId;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it('accepts valid visit photo with distinct original SHA-256, prevents duplicates, and authorizes downloads without leaking storage internals', async () => {
    const compressedJpeg = makeJpeg('potato-leaf-compressed-sample');
    const contentHash = sha256Hex(compressedJpeg);
    const originalHash = sha256Hex(Buffer.from('full-res-original-raw-bytes'));
    const clientPhotoId = '01900000-0000-7000-8000-000000005001';

    const upload = await binaryReq('POST', '/api/v1/field/media/upload', compressedJpeg, {
      authorization: `Bearer ${repAToken}`,
      'content-type': 'image/jpeg',
      'x-entity-type': 'VISIT_PHOTO',
      'x-entity-id': clientPhotoId,
      'x-content-sha256': contentHash,
      'x-original-sha256': originalHash,
      'idempotency-key': 'media-idem-1',
      'x-metadata-json': JSON.stringify({
        farmId,
        visitId,
        photoSlotType: 'LEAF',
        capturedAt: '2026-12-20T07:55:00.000Z',
        latitude: 15.551,
        longitude: 32.551,
        gpsAccuracyMeters: 18,
        originalFileSizeBytes: 2_500_000,
        notes: 'Upper canopy lesion',
      }),
    });

    assert.equal(upload.status, 201);
    assert.equal(upload.body.accepted, true);
    assert.equal(upload.body.replayed, false);
    assert.equal(upload.body.retainLocalCopy, true);

    const mediaId = upload.body.mediaId as string;
    const storageRef = upload.body.storageRef as string;
    assert.equal(storageRef, `media://${mediaId}`);

    const media = upload.body.media as Record<string, unknown>;
    assert.equal(media.uploadedByUserId, repAId);
    assert.equal(media.contentSha256, contentHash);
    assert.equal(media.originalSha256, originalHash);
    assert.equal(media.isCompressed, true);
    assert.equal(media.locationQuality, 'WEAK_APPROXIMATE');
    assert.equal(media.photoSlotType, 'LEAF');
    // Ensure internal storage bucket/object key/credentials never leak
    assert.equal('bucketName' in media, false);
    assert.equal('objectKey' in media, false);

    // Duplicate retry with identical key + hash -> 200 replayed
    const replay = await binaryReq('POST', '/api/v1/field/media/upload', compressedJpeg, {
      authorization: `Bearer ${repAToken}`,
      'content-type': 'image/jpeg',
      'x-entity-type': 'VISIT_PHOTO',
      'x-entity-id': clientPhotoId,
      'x-content-sha256': contentHash,
      'idempotency-key': 'media-idem-1',
      'x-metadata-json': JSON.stringify({ farmId, visitId }),
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.replayed, true);
    assert.equal(replay.body.mediaId, mediaId);

    // Same idempotency key with DIFFERENT hash -> 409 Conflict
    const differentBytes = makeJpeg('tampered-different-content');
    const conflict = await binaryReq('POST', '/api/v1/field/media/upload', differentBytes, {
      authorization: `Bearer ${repAToken}`,
      'content-type': 'image/jpeg',
      'x-entity-type': 'VISIT_PHOTO',
      'x-content-sha256': sha256Hex(differentBytes),
      'idempotency-key': 'media-idem-1',
      'x-metadata-json': JSON.stringify({ farmId, visitId }),
    });
    assert.equal(conflict.status, 409);

    // Authorized download by owner and assigned expert
    const repDownload = await fetch(`${baseUrl}/api/v1/media/${mediaId}/download`, {
      headers: { authorization: `Bearer ${repAToken}` },
    });
    assert.equal(repDownload.status, 200);
    assert.equal(repDownload.headers.get('content-type'), 'image/jpeg');
    assert.equal(repDownload.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(repDownload.headers.get('x-content-sha256'), contentHash);
    assert.equal(repDownload.headers.get('x-original-sha256'), originalHash);
    assert.deepEqual(Buffer.from(await repDownload.arrayBuffer()), compressedJpeg);

    const expertDownload = await fetch(`${baseUrl}/api/v1/media/${mediaId}/download`, {
      headers: { authorization: `Bearer ${expertAssignedToken}` },
    });
    assert.equal(expertDownload.status, 200);

    // Unauthorized download denied for Rep B and unassigned expert
    const repBDl = await fetch(`${baseUrl}/api/v1/media/${mediaId}/download`, {
      headers: { authorization: `Bearer ${repBToken}` },
    });
    assert.equal(repBDl.status, 403);

    const unassignedDl = await fetch(`${baseUrl}/api/v1/media/${mediaId}/download`, {
      headers: { authorization: `Bearer ${expertUnassignedToken}` },
    });
    assert.equal(unassignedDl.status, 403);
  });

  it('supports PDF review attachments, follow-up photos, and extensible future categories', async () => {
    const requestId = '01900000-0000-7000-8000-000000006001';
    const pdfRes = await binaryReq('POST', '/api/v1/media', SAMPLE_PDF, {
      authorization: `Bearer ${repAToken}`,
      'content-type': 'application/pdf',
      'x-media-category': 'ATTACHMENT', // Android alias
      'x-content-sha256': sha256Hex(SAMPLE_PDF),
      'x-metadata-json': JSON.stringify({ farmId, requestId }),
    });
    assert.equal(pdfRes.status, 201);
    assert.equal(
      (pdfRes.body.media as Record<string, unknown>).mediaCategory,
      'REQUEST_ATTACHMENT',
    );

    const followUpJpeg = makeJpeg('followup-photo-1');
    const fuRes = await binaryReq('POST', '/api/v1/media', followUpJpeg, {
      authorization: `Bearer ${repAToken}`,
      'content-type': 'image/jpeg',
      'x-media-category': 'FOLLOWUP_PHOTO',
      'x-content-sha256': sha256Hex(followUpJpeg),
      'x-metadata-json': JSON.stringify({
        farmId,
        treatmentId: '01900000-0000-7000-8000-000000007001',
        followUpId: '01900000-0000-7000-8000-000000007002',
      }),
    });
    assert.equal(fuRes.status, 201);

    // Future additional media category configured without code changes
    const soilJpeg = makeJpeg('soil-sample');
    const soilRes = await binaryReq('POST', '/api/v1/media', soilJpeg, {
      authorization: `Bearer ${repAToken}`,
      'content-type': 'image/jpeg',
      'x-media-category': 'SOIL_SAMPLE_PHOTO',
      'x-content-sha256': sha256Hex(soilJpeg),
      'x-metadata-json': JSON.stringify({ farmId }),
    });
    assert.equal(soilRes.status, 201);
  });

  it('rejects invalid MIME, invalid hash, oversized file, missing legacy metadata, and unauthorized uploads while logging failures', async () => {
    // 1. No auth -> 401
    const unauth = await binaryReq('POST', '/api/v1/media', makeJpeg('x'), {
      'content-type': 'image/jpeg',
    });
    assert.equal(unauth.status, 401);

    // 2. Unauthorized rep uploading to Rep A's farm -> 403
    const jpg = makeJpeg('unauthorized');
    const repBUpload = await binaryReq('POST', '/api/v1/media', jpg, {
      authorization: `Bearer ${repBToken}`,
      'content-type': 'image/jpeg',
      'x-media-category': 'VISIT_PHOTO',
      'x-content-sha256': sha256Hex(jpg),
      'x-metadata-json': JSON.stringify({ farmId, visitId }),
    });
    assert.equal(repBUpload.status, 403);

    // 3. Invalid MIME / spoofed HTML content -> 415
    const html = Buffer.from('<svg onload=alert(1)></svg>', 'utf8');
    const badMime = await binaryReq('POST', '/api/v1/media', html, {
      authorization: `Bearer ${repAToken}`,
      'content-type': 'image/jpeg',
      'x-media-category': 'VISIT_PHOTO',
      'x-content-sha256': sha256Hex(html),
      'x-metadata-json': JSON.stringify({ farmId, visitId }),
    });
    assert.equal(badMime.status, 415);

    // 4. Invalid SHA-256 hash -> 422
    const badHash = await binaryReq('POST', '/api/v1/media', jpg, {
      authorization: `Bearer ${repAToken}`,
      'content-type': 'image/jpeg',
      'x-media-category': 'VISIT_PHOTO',
      'x-content-sha256': 'a'.repeat(64),
      'x-metadata-json': JSON.stringify({ farmId, visitId }),
    });
    assert.equal(badHash.status, 422);

    // 5. Oversized file (maxImageBytes=2048) -> 413
    const bigJpeg = makeJpeg('X'.repeat(3000));
    const oversized = await binaryReq('POST', '/api/v1/media', bigJpeg, {
      authorization: `Bearer ${repAToken}`,
      'content-type': 'image/jpeg',
      'x-media-category': 'VISIT_PHOTO',
      'x-content-sha256': sha256Hex(bigJpeg),
      'x-metadata-json': JSON.stringify({ farmId, visitId }),
    });
    assert.equal(oversized.status, 413);

    // 6. Legacy Android request missing required farmId metadata -> 400
    const missingMeta = await binaryReq('POST', '/api/v1/field/media/upload', jpg, {
      authorization: `Bearer ${repAToken}`,
      'content-type': 'image/jpeg',
      'x-entity-type': 'VISIT_PHOTO',
      'x-content-sha256': sha256Hex(jpg),
    });
    assert.equal(missingMeta.status, 400);

    // Admin can inspect logged upload failures, all with retainLocalCopy=true
    const failuresRes = await jsonReq('GET', '/api/v1/admin/media/upload-failures', {
      token: adminToken,
    });
    assert.equal(failuresRes.status, 200);
    const items = failuresRes.body.items as Array<Record<string, unknown>>;
    assert.ok(items.length >= 4);
    assert.ok(items.every((f) => f.retainLocalCopy === true));
  });

  it('supports interrupted and resumable chunked uploads with final SHA-256 verification', async () => {
    const fullImage = makeJpeg('R'.repeat(1200));
    const part1 = fullImage.subarray(0, 700);
    const part2 = fullImage.subarray(700);
    const expectedHash = sha256Hex(fullImage);

    // 1. Initiate session
    const initRes = await jsonReq('POST', '/api/v1/media/uploads', {
      token: repAToken,
      body: {
        mediaCategory: 'VISIT_PHOTO',
        farmId,
        visitId,
        photoSlotType: 'STEM',
        declaredMimeType: 'image/jpeg',
        expectedSizeBytes: fullImage.length,
        contentSha256: expectedHash,
        idempotencyKey: 'resumable-idem-1',
      },
    });
    assert.equal(initRes.status, 201);
    const uploadId = (initRes.body.session as { uploadId: string }).uploadId;

    // 2. Upload part 1 (simulate interruption before part 2)
    const p1Res = await binaryReq(
      'PUT',
      `/api/v1/media/uploads/${uploadId}/parts/1`,
      part1,
      {
        authorization: `Bearer ${repAToken}`,
        'content-type': 'application/octet-stream',
        'x-part-sha256': sha256Hex(part1),
      },
    );
    assert.equal(p1Res.status, 200);
    assert.equal((p1Res.body.session as { bytesReceived: number }).bytesReceived, part1.length);

    // 3. Premature complete fails (interrupted upload preserved)
    const premature = await jsonReq('POST', `/api/v1/media/uploads/${uploadId}/complete`, {
      token: repAToken,
    });
    assert.equal(premature.status, 400);

    // 4. Client queries session state to resume
    const stateRes = await jsonReq('GET', `/api/v1/media/uploads/${uploadId}`, {
      token: repAToken,
    });
    assert.equal(stateRes.status, 200);
    const uploadedParts = (stateRes.body.session as { uploadedParts: Array<{ partNumber: number }> }).uploadedParts;
    assert.deepEqual(uploadedParts.map((p) => p.partNumber), [1]);

    // 5. Rep B cannot inspect or upload to Rep A's session
    const repBState = await jsonReq('GET', `/api/v1/media/uploads/${uploadId}`, {
      token: repBToken,
    });
    assert.equal(repBState.status, 403);

    // 6. Resume with part 2 and complete
    const p2Res = await binaryReq(
      'PUT',
      `/api/v1/media/uploads/${uploadId}/parts/2`,
      part2,
      {
        authorization: `Bearer ${repAToken}`,
        'content-type': 'application/octet-stream',
        'x-part-sha256': sha256Hex(part2),
      },
    );
    assert.equal(p2Res.status, 200);

    const completeRes = await jsonReq('POST', `/api/v1/media/uploads/${uploadId}/complete`, {
      token: repAToken,
    });
    assert.equal(completeRes.status, 201);
    assert.equal(completeRes.body.accepted, true);
    const mediaId = completeRes.body.mediaId as string;

    // 7. Verify assembled binary downloads byte-for-byte
    const dl = await fetch(`${baseUrl}/api/v1/media/${mediaId}/download`, {
      headers: { authorization: `Bearer ${repAToken}` },
    });
    assert.equal(dl.status, 200);
    assert.deepEqual(Buffer.from(await dl.arrayBuffer()), fullImage);
  });
});
