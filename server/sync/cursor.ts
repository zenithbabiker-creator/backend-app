import crypto from 'node:crypto';
import { AppError } from '../auth/errors.ts';

/**
 * Canonicalizes JSON values with deterministically sorted object keys so that
 * harmless key-order differences produce identical SHA-256 payload hashes while
 * any real field value change produces a distinct hash.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const pairs = keys
      .filter((k) => obj[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`);
    return `{${pairs.join(',')}}`;
  }
  return JSON.stringify(String(value));
}

export function hashCanonicalPayload(parsedPayload: unknown): string {
  const canonical = canonicalizeJson(parsedPayload);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export interface DecodedSyncCursor {
  v: 1;
  seq: number;
  scopeHash: string;
}

export function computeScopeHash(actorUserId: string): string {
  return crypto
    .createHash('sha256')
    .update(`sync-scope:${actorUserId}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
}

export function encodeSyncCursor(seq: number, actorUserId: string): string {
  const payload: DecodedSyncCursor = {
    v: 1,
    seq: Math.max(0, Math.trunc(seq)),
    scopeHash: computeScopeHash(actorUserId),
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeSyncCursor(
  rawCursor: string,
  actorUserId: string,
): DecodedSyncCursor {
  let parsed: unknown;
  try {
    const json = Buffer.from(rawCursor, 'base64url').toString('utf8');
    parsed = JSON.parse(json);
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid pull cursor format.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid pull cursor payload.');
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.v !== 1 ||
    typeof obj.seq !== 'number' ||
    !Number.isInteger(obj.seq) ||
    obj.seq < 0 ||
    typeof obj.scopeHash !== 'string'
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid pull cursor fields.');
  }

  if (obj.scopeHash !== computeScopeHash(actorUserId)) {
    throw new AppError(
      403,
      'RESOURCE_OUT_OF_SCOPE',
      'Pull cursor does not belong to the authenticated user.',
    );
  }

  return { v: 1, seq: obj.seq, scopeHash: obj.scopeHash };
}
