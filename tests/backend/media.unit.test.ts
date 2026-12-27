import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { PostgresMediaStore } from '../../server/media/postgresStore.ts';
import type { SqlExecutor, SqlQueryResult } from '../../server/domain/repository.ts';
import { DEFAULT_MEDIA_CATEGORIES } from '../../server/media/types.ts';
import {
  detectMimeTypeFromContent,
  normalizeMediaCategory,
  parseRequiredSha256,
  sha256Hex,
  validateBinaryContent,
} from '../../server/media/validation.ts';

const SAMPLE_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01,
  0x00, 0x00, 0x01,
]);
const SAMPLE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const SAMPLE_WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii'),
]);
const SAMPLE_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'ascii');
const FAKE_HTML = Buffer.from('<html><script>alert(1)</script></html>', 'utf8');

const VISIT_PHOTO_RULE = DEFAULT_MEDIA_CATEGORIES.find(
  (c) => c.categoryCode === 'VISIT_PHOTO',
)!;
const ATTACHMENT_RULE = DEFAULT_MEDIA_CATEGORIES.find(
  (c) => c.categoryCode === 'REQUEST_ATTACHMENT',
)!;

describe('Phase B5 Media validation & integrity rules', () => {
  it('detects authentic magic bytes for JPEG, PNG, WebP, and PDF and rejects HTML/SVG/executables', () => {
    assert.equal(detectMimeTypeFromContent(SAMPLE_JPEG)?.mimeType, 'image/jpeg');
    assert.equal(detectMimeTypeFromContent(SAMPLE_PNG)?.mimeType, 'image/png');
    assert.equal(detectMimeTypeFromContent(SAMPLE_WEBP)?.mimeType, 'image/webp');
    assert.equal(detectMimeTypeFromContent(SAMPLE_PDF)?.mimeType, 'application/pdf');
    assert.equal(detectMimeTypeFromContent(FAKE_HTML), null);
    assert.equal(
      detectMimeTypeFromContent(Buffer.from('MZ\x90\x00executable')),
      null,
    );
  });

  it('maps Android ATTACHMENT entity type to canonical REQUEST_ATTACHMENT', () => {
    assert.equal(normalizeMediaCategory('attachment'), 'REQUEST_ATTACHMENT');
    assert.equal(normalizeMediaCategory('VISIT_PHOTO'), 'VISIT_PHOTO');
  });

  it('accepts valid JPEG with matching SHA-256 and rejects spoofed MIME or bad hash', () => {
    const hash = sha256Hex(SAMPLE_JPEG);
    const ok = validateBinaryContent({
      bytes: SAMPLE_JPEG,
      category: VISIT_PHOTO_RULE,
      declaredMimeType: 'image/jpeg',
      expectedContentSha256: hash,
      maxAllowedBytes: 1024 * 1024,
    });
    assert.equal(ok.detectedMimeType, 'image/jpeg');
    assert.equal(ok.actualSha256, hash);

    // PNG bytes claiming to be JPEG -> 415
    assert.throws(
      () =>
        validateBinaryContent({
          bytes: SAMPLE_PNG,
          category: VISIT_PHOTO_RULE,
          declaredMimeType: 'image/jpeg',
          expectedContentSha256: sha256Hex(SAMPLE_PNG),
          maxAllowedBytes: 1024 * 1024,
        }),
      /does not match/,
    );

    // PDF disallowed for VISIT_PHOTO -> 415
    assert.throws(
      () =>
        validateBinaryContent({
          bytes: SAMPLE_PDF,
          category: VISIT_PHOTO_RULE,
          declaredMimeType: 'application/pdf',
          expectedContentSha256: sha256Hex(SAMPLE_PDF),
          maxAllowedBytes: 1024 * 1024,
        }),
      /not allowed/,
    );

    // PDF allowed for REQUEST_ATTACHMENT
    assert.doesNotThrow(() =>
      validateBinaryContent({
        bytes: SAMPLE_PDF,
        category: ATTACHMENT_RULE,
        declaredMimeType: 'application/pdf',
        expectedContentSha256: sha256Hex(SAMPLE_PDF),
        maxAllowedBytes: 1024 * 1024,
      }),
    );

    // Bad SHA-256 digest -> 422
    assert.throws(
      () =>
        validateBinaryContent({
          bytes: SAMPLE_JPEG,
          category: VISIT_PHOTO_RULE,
          declaredMimeType: 'image/jpeg',
          expectedContentSha256: '0'.repeat(64),
          maxAllowedBytes: 1024 * 1024,
        }),
      /integrity verification failed/,
    );

    // Oversized -> 413
    assert.throws(
      () =>
        validateBinaryContent({
          bytes: SAMPLE_JPEG,
          category: VISIT_PHOTO_RULE,
          declaredMimeType: 'image/jpeg',
          expectedContentSha256: hash,
          maxAllowedBytes: 8,
        }),
      /exceeds maximum allowed/,
    );

    // Malformed SHA-256 format -> 400
    assert.throws(() => parseRequiredSha256('not-a-hash', 'X-Content-SHA256'));
  });
});

describe('Phase B5 PostgreSQL migration & repository contract (offline)', () => {
  it('migration defines extensible categories, distinct hashes, resumable tables, and retain_local_copy invariant', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'db/migrations/0002_phase_b5_media_storage.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    assert.match(sql, /CREATE TABLE IF NOT EXISTS media_categories/i);
    assert.match(sql, /'VISIT_PHOTO'/);
    assert.match(sql, /'REQUEST_ATTACHMENT'/);
    assert.match(sql, /'FOLLOWUP_PHOTO'/);
    assert.match(sql, /content_sha256/);
    assert.match(sql, /original_sha256/);
    assert.match(sql, /media_upload_sessions/i);
    assert.match(sql, /media_upload_parts/i);
    assert.match(sql, /retain_local_copy\s+BOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+TRUE\s+CHECK\s*\(retain_local_copy = TRUE\)/i);
    const sqlNoComments = sql.replace(/--.*$/gm, '');
    assert.doesNotMatch(sqlNoComments, /firebase|cloudsql|google cloud/i);
  });

  it('PostgresMediaStore binds parameters cleanly for failure logging and resumable parts', async () => {
    const calls: Array<{ sql: string; params: readonly unknown[] | undefined }> = [];
    const mockDb: SqlExecutor = {
      async query<T>(sql: string, params?: readonly unknown[]): Promise<SqlQueryResult<T>> {
        calls.push({ sql, params });
        if (sql.includes('INSERT INTO media_upload_failures')) {
          return {
            rows: [
              {
                failure_id: params?.[0],
                request_id: params?.[1],
                upload_id: params?.[2],
                actor_user_id: params?.[3],
                installation_id: params?.[4],
                media_category: params?.[5],
                client_entity_id: params?.[6],
                idempotency_key: params?.[7],
                farm_id: params?.[8],
                reason_code: params?.[9],
                message: params?.[10],
                created_at: params?.[11],
              },
            ] as T[],
            rowCount: 1,
          };
        }
        return { rows: [] as T[], rowCount: 0 };
      },
    };
    const store = new PostgresMediaStore(mockDb);
    const logged = await store.logUploadFailure({
      failureId: '01900000-0000-7000-8000-00000000abcd',
      requestId: 'req-1',
      uploadId: null,
      actorUserId: '01900000-0000-7000-8000-000000000001',
      installationId: null,
      mediaCategory: 'VISIT_PHOTO',
      clientEntityId: null,
      idempotencyKey: 'idem-1',
      farmId: null,
      reasonCode: 'VALIDATION_ERROR',
      message: 'Hash mismatch',
      retainLocalCopy: true,
      createdAt: '2026-12-25T10:00:00.000Z',
    });
    assert.equal(logged.retainLocalCopy, true);
    assert.ok(calls[0].sql.includes('retain_local_copy'));
    assert.equal(calls[0].params?.[9], 'VALIDATION_ERROR');
  });
});
