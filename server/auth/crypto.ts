import crypto from 'node:crypto';
import { AppError } from './errors.ts';
import type { AccessTokenClaims, UserRole } from './types.ts';
import { USER_ROLES } from './types.ts';

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_SALT_LENGTH = 16;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 128;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

export function isValidUuidV4(value: string): boolean {
  return UUID_V4_REGEX.test(value);
}

export function generateId(): string {
  return crypto.randomUUID();
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  if (email.length < 5 || email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function validatePasswordStrength(password: string): string | null {
  if (typeof password !== 'string') {
    return 'Password must be a string.';
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Password must not exceed ${MAX_PASSWORD_LENGTH} characters.`;
  }
  if (password.trim().length < MIN_PASSWORD_LENGTH) {
    return 'Password must not rely on leading or trailing whitespace.';
  }
  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);
  const classCount = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;
  if (password.length < 14 && classCount < 3) {
    return 'Password must include at least three of: lowercase, uppercase, digits, symbols (or be 14+ characters with at least two classes).';
  }
  if (classCount < 2) {
    return 'Password must include at least two character classes.';
  }
  return null;
}

function scryptDerive(
  password: string,
  salt: Buffer,
  keyLength: number,
  params: ScryptParams,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password.normalize('NFKC'),
      salt,
      keyLength,
      {
        N: params.N,
        r: params.r,
        p: params.p,
        maxmem: SCRYPT_MAXMEM,
      },
      (err, derivedKey) => {
        if (err) reject(err);
        else resolve(derivedKey);
      },
    );
  });
}

export async function hashPassword(
  password: string,
  params: ScryptParams = { N: 16384, r: 8, p: 1 },
): Promise<string> {
  const salt = crypto.randomBytes(SCRYPT_SALT_LENGTH);
  const derived = await scryptDerive(password, salt, SCRYPT_KEY_LENGTH, params);
  return [
    'scrypt',
    String(params.N),
    String(params.r),
    String(params.p),
    salt.toString('base64url'),
    derived.toString('base64url'),
  ].join('$');
}

export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }
  const N = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 1024 ||
    N > 131072 ||
    (N & (N - 1)) !== 0 ||
    r < 1 ||
    r > 32 ||
    p < 1 ||
    p > 16
  ) {
    return false;
  }
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (salt.length < 8 || expected.length < 32) {
    return false;
  }
  const actual = await scryptDerive(password, salt, expected.length, { N, r, p });
  return timingSafeEqualBuffers(actual, expected);
}

let cachedDummyHashPromise: Promise<string> | null = null;
export function getDummyPasswordHash(params: ScryptParams): Promise<string> {
  if (!cachedDummyHashPromise) {
    cachedDummyHashPromise = hashPassword(
      'Dummy-Constant-Time-Verification-Value-01!',
      params,
    );
  }
  return cachedDummyHashPromise;
}

export function timingSafeEqualBuffers(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function generateRefreshTokenSecret(): string {
  return `rt_${crypto.randomBytes(32).toString('base64url')}`;
}

export function hashTokenSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
}

function base64UrlEncodeJson(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function signHs256(signingInput: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(signingInput, 'utf8')
    .digest('base64url');
}

export function signAccessToken(
  claims: Omit<AccessTokenClaims, 'jti' | 'iat' | 'exp'>,
  options: {
    secret: string;
    ttlSeconds: number;
    nowMs: number;
  },
): { token: string; claims: AccessTokenClaims } {
  const iat = Math.floor(options.nowMs / 1000);
  const fullClaims: AccessTokenClaims = {
    ...claims,
    jti: generateId(),
    iat,
    exp: iat + options.ttlSeconds,
  };
  const headerB64 = base64UrlEncodeJson({ alg: 'HS256', typ: 'JWT' });
  const payloadB64 = base64UrlEncodeJson(fullClaims);
  const signingInput = `${headerB64}.${payloadB64}`;
  const signatureB64 = signHs256(signingInput, options.secret);
  return {
    token: `${signingInput}.${signatureB64}`,
    claims: fullClaims,
  };
}

export function verifyAccessToken(
  token: string,
  options: {
    secret: string;
    issuer: string;
    audience: string;
    nowMs: number;
    clockSkewSeconds?: number;
  },
): AccessTokenClaims {
  const segments = token.split('.');
  if (segments.length !== 3) {
    throw new AppError(401, 'TOKEN_INVALID', 'Access token is malformed.');
  }
  const [headerB64, payloadB64, signatureB64] = segments;
  if (!headerB64 || !payloadB64 || !signatureB64) {
    throw new AppError(401, 'TOKEN_INVALID', 'Access token is malformed.');
  }

  let header: unknown;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
  } catch {
    throw new AppError(401, 'TOKEN_INVALID', 'Access token header is invalid.');
  }
  if (
    typeof header !== 'object' ||
    header === null ||
    (header as Record<string, unknown>).alg !== 'HS256' ||
    (header as Record<string, unknown>).typ !== 'JWT'
  ) {
    throw new AppError(401, 'TOKEN_INVALID', 'Access token algorithm is not allowed.');
  }

  const expectedSig = Buffer.from(
    signHs256(`${headerB64}.${payloadB64}`, options.secret),
    'base64url',
  );
  const providedSig = Buffer.from(signatureB64, 'base64url');
  if (!timingSafeEqualBuffers(expectedSig, providedSig)) {
    throw new AppError(401, 'TOKEN_INVALID', 'Access token signature is invalid.');
  }

  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    );
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('not object');
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    throw new AppError(401, 'TOKEN_INVALID', 'Access token payload is invalid.');
  }

  const sub = payload.sub;
  const role = payload.role;
  const sid = payload.sid;
  const iid = payload.iid;
  const jti = payload.jti;
  const ver = payload.ver;
  const iss = payload.iss;
  const aud = payload.aud;
  const iat = payload.iat;
  const exp = payload.exp;

  if (
    typeof sub !== 'string' ||
    !sub ||
    typeof role !== 'string' ||
    !(USER_ROLES as readonly string[]).includes(role) ||
    typeof sid !== 'string' ||
    !sid ||
    !(iid === null || typeof iid === 'string') ||
    typeof jti !== 'string' ||
    !jti ||
    typeof ver !== 'number' ||
    !Number.isInteger(ver) ||
    typeof iat !== 'number' ||
    !Number.isFinite(iat) ||
    typeof exp !== 'number' ||
    !Number.isFinite(exp) ||
    iss !== options.issuer ||
    aud !== options.audience
  ) {
    throw new AppError(401, 'TOKEN_INVALID', 'Access token claims are invalid.');
  }

  const nowSec = Math.floor(options.nowMs / 1000);
  const skew = options.clockSkewSeconds ?? 5;
  if (exp <= nowSec - skew) {
    throw new AppError(401, 'TOKEN_EXPIRED', 'Access token has expired.');
  }
  if (iat > nowSec + skew) {
    throw new AppError(401, 'TOKEN_INVALID', 'Access token issued-at time is invalid.');
  }

  return {
    sub,
    role: role as UserRole,
    sid,
    iid: iid as string | null,
    jti,
    ver,
    iss,
    aud,
    iat,
    exp,
  };
}
