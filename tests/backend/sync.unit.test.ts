import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  decodeSyncCursor,
  encodeSyncCursor,
  hashCanonicalPayload,
} from '../../server/sync/cursor.ts';
import { SyncRateLimiter } from '../../server/sync/rateLimiter.ts';

describe('Phase B7 Canonical payload hashing & cursor safety', () => {
  it('produces identical SHA-256 regardless of JSON key ordering and differs on value change', () => {
    const a = { farmId: '1', state: 'Gezira', meta: { b: 2, a: 1 } };
    const b = { meta: { a: 1, b: 2 }, state: 'Gezira', farmId: '1' };
    const c = { farmId: '1', state: 'River Nile', meta: { a: 1, b: 2 } };

    assert.equal(hashCanonicalPayload(a), hashCanonicalPayload(b));
    assert.notEqual(hashCanonicalPayload(a), hashCanonicalPayload(c));
  });

  it('encodes/decodes user-scoped opaque cursors and blocks cross-user replay', () => {
    const cursor = encodeSyncCursor(42, 'user-a');
    assert.equal(decodeSyncCursor(cursor, 'user-a').seq, 42);
    assert.throws(() => decodeSyncCursor(cursor, 'user-b'), /does not belong/);
    assert.throws(() => decodeSyncCursor('not-valid-base64!!!', 'user-a'), /Invalid/);
  });

  it('enforces sync rate limit with explicit Retry-After seconds', () => {
    let now = 1_000_000;
    const limiter = new SyncRateLimiter({ windowMs: 60_000, maxRequests: 2 }, () => now);
    assert.equal(limiter.consume('u:i').remaining, 1);
    assert.equal(limiter.consume('u:i').remaining, 0);
    assert.throws(
      () => limiter.consume('u:i'),
      (err: unknown) =>
        Boolean(
          err &&
            typeof err === 'object' &&
            'statusCode' in err &&
            (err as { statusCode: number; retryAfterSeconds?: number }).statusCode === 429 &&
            ((err as { retryAfterSeconds?: number }).retryAfterSeconds ?? 0) >= 1,
        ),
    );
    now += 61_000;
    assert.equal(limiter.consume('u:i').remaining, 1);
  });

  it('migration defines idempotency ledger, monotonic change feed, tombstones, checkpoints, and zero Google Cloud/Firebase', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'db/migrations/0003_phase_b7_sync_engine.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS sync_operations/i);
    assert.match(sql, /sync_operations_actor_idem_uniq/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS sync_change_feed/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS sync_tombstones/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS sync_pull_checkpoints/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS sync_conflicts/i);
    assert.match(sql, /review_request_response_history/i);
    const noComments = sql.replace(/--.*$/gm, '');
    assert.doesNotMatch(noComments, /firebase|cloudsql|google cloud/i);
  });
});
