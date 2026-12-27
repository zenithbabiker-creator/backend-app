import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AuditLogger, redactSensitiveDetails } from '../../server/auth/audit.ts';
import {
  canAuthorDiagnosis,
  canCreateFarm,
  canCreateOrCloseReviewRequest,
  canManageDevice,
  canManageSession,
  canManageUsers,
  canReadFarm,
  canRespondToReviewRequest,
  canUpdateFarm,
  canViewAuditLogs,
} from '../../server/auth/authorization.ts';
import { loadAuthConfig } from '../../server/auth/config.ts';
import {
  generateRefreshTokenSecret,
  hashPassword,
  hashTokenSecret,
  isValidUuidV4,
  signAccessToken,
  validatePasswordStrength,
  verifyAccessToken,
  verifyPassword,
} from '../../server/auth/crypto.ts';
import { AppError } from '../../server/auth/errors.ts';
import { AuthRateLimiter } from '../../server/auth/rateLimiter.ts';
import type {
  AuthenticatedActor,
  DeviceRecord,
  FarmResourceRecord,
  SessionRecord,
} from '../../server/auth/types.ts';

function makeActor(overrides: Partial<AuthenticatedActor>): AuthenticatedActor {
  return {
    userId: 'user-default',
    email: 'user@example.com',
    fullName: 'Test User',
    role: 'FIELD_REPRESENTATIVE',
    sessionId: 'sess-1',
    installationId: null,
    tokenVersion: 1,
    assignedStates: [],
    assignedFarmIds: [],
    ...overrides,
  };
}

function makeFarm(overrides: Partial<FarmResourceRecord> = {}): FarmResourceRecord {
  const now = new Date().toISOString();
  return {
    farmId: '01941234-5678-7abc-8def-0123456789ab',
    shortCode: 'SD-4567-89AB',
    farmNameOrCode: 'North Plot',
    state: 'Khartoum',
    locality: 'Bahri',
    areaName: 'Block A',
    ownerUserId: 'rep-1',
    assignedExpertUserIds: [],
    notes: null,
    createdAt: now,
    updatedAt: now,
    createdByUserId: 'rep-1',
    updatedByUserId: 'rep-1',
    ...overrides,
  };
}

describe('Password Hashing & Policy', () => {
  it('hashes with unique random salt using scrypt and verifies cleanly', async () => {
    const pw = 'StrongField!2026';
    const hashA = await hashPassword(pw, { N: 1024, r: 8, p: 1 });
    const hashB = await hashPassword(pw, { N: 1024, r: 8, p: 1 });
    assert.notEqual(hashA, hashB);
    assert.ok(hashA.startsWith('scrypt$1024$8$1$'));
    assert.equal(hashA.includes(pw), false);
    assert.equal(await verifyPassword(pw, hashA), true);
    assert.equal(await verifyPassword('WrongField!2026', hashA), false);
    assert.equal(await verifyPassword(pw, 'invalid-hash'), false);
  });

  it('enforces password strength rules', () => {
    assert.ok(validatePasswordStrength('short'));
    assert.ok(validatePasswordStrength('onlylowercaseletters'));
    assert.equal(validatePasswordStrength('StrongPass1!'), null);
    assert.equal(validatePasswordStrength('long valid passphrase here'), null);
  });
});

describe('Access Tokens (HS256 JWT) & Refresh Token Secrets', () => {
  const secret = 'test-secret-with-at-least-32-characters-entropy-12345';

  it('signs and verifies valid short-lived HS256 token', () => {
    const nowMs = Date.UTC(2026, 11, 25, 10, 0, 0);
    const { token, claims } = signAccessToken(
      {
        sub: 'u-1',
        role: 'AGRICULTURAL_EXPERT',
        sid: 's-1',
        iid: null,
        ver: 2,
        iss: 'app-agri-tech-backend',
        aud: 'app-agri-tech-clients',
      },
      { secret, ttlSeconds: 900, nowMs },
    );
    assert.equal(claims.exp - claims.iat, 900);
    const verified = verifyAccessToken(token, {
      secret,
      issuer: 'app-agri-tech-backend',
      audience: 'app-agri-tech-clients',
      nowMs: nowMs + 60_000,
    });
    assert.equal(verified.sub, 'u-1');
    assert.equal(verified.role, 'AGRICULTURAL_EXPERT');
    assert.equal(verified.ver, 2);
  });

  it('rejects expired, tampered, wrong-issuer, and alg:none tokens', () => {
    const nowMs = Date.UTC(2026, 11, 25, 10, 0, 0);
    const { token } = signAccessToken(
      {
        sub: 'u-1',
        role: 'FIELD_REPRESENTATIVE',
        sid: 's-1',
        iid: null,
        ver: 1,
        iss: 'app-agri-tech-backend',
        aud: 'app-agri-tech-clients',
      },
      { secret, ttlSeconds: 60, nowMs },
    );

    assert.throws(
      () =>
        verifyAccessToken(token, {
          secret,
          issuer: 'app-agri-tech-backend',
          audience: 'app-agri-tech-clients',
          nowMs: nowMs + 120_000,
        }),
      (err: unknown) => err instanceof AppError && err.code === 'TOKEN_EXPIRED',
    );

    const parts = token.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')),
        role: 'ADMINISTRATOR',
      }),
    ).toString('base64url');
    assert.throws(
      () =>
        verifyAccessToken(`${parts[0]}.${tamperedPayload}.${parts[2]}`, {
          secret,
          issuer: 'app-agri-tech-backend',
          audience: 'app-agri-tech-clients',
          nowMs,
        }),
      (err: unknown) => err instanceof AppError && err.code === 'TOKEN_INVALID',
    );

    const noneHeader = Buffer.from(
      JSON.stringify({ alg: 'none', typ: 'JWT' }),
    ).toString('base64url');
    assert.throws(
      () =>
        verifyAccessToken(`${noneHeader}.${parts[1]}.`, {
          secret,
          issuer: 'app-agri-tech-backend',
          audience: 'app-agri-tech-clients',
          nowMs,
        }),
      (err: unknown) => err instanceof AppError && err.code === 'TOKEN_INVALID',
    );

    assert.throws(
      () =>
        verifyAccessToken(token, {
          secret,
          issuer: 'wrong-issuer',
          audience: 'app-agri-tech-clients',
          nowMs,
        }),
      (err: unknown) => err instanceof AppError && err.code === 'TOKEN_INVALID',
    );
  });

  it('generates opaque refresh tokens and deterministic SHA-256 hashes', () => {
    const t1 = generateRefreshTokenSecret();
    const t2 = generateRefreshTokenSecret();
    assert.ok(t1.startsWith('rt_'));
    assert.notEqual(t1, t2);
    assert.equal(hashTokenSecret(t1).length, 64);
    assert.notEqual(hashTokenSecret(t1), t1);
    assert.equal(isValidUuidV4('550e8400-e29b-41d4-a716-446655440000'), true);
    assert.equal(isValidUuidV4('01941234-5678-7abc-8def-0123456789ab'), false);
  });
});

describe('Rate Limiter & Brute-Force Lockout', () => {
  it('locks out after consecutive failures and clears on success', () => {
    let nowMs = 1_000_000;
    const config = loadAuthConfig({ now: () => nowMs });
    const limiter = new AuthRateLimiter(
      {
        ...config.rateLimits,
        loginMaxAttemptsPerIp: 100,
        loginMaxConsecutiveFailures: 3,
        loginLockoutBaseMs: 60_000,
        loginLockoutMaxMs: 300_000,
      },
      () => nowMs,
    );

    assert.equal(limiter.checkLoginAllowed('1.2.3.4', 'rep@ex.com').allowed, true);
    limiter.recordLoginFailure('1.2.3.4', 'rep@ex.com');
    limiter.recordLoginFailure('1.2.3.4', 'rep@ex.com');
    assert.equal(limiter.checkLoginAllowed('1.2.3.4', 'rep@ex.com').allowed, true);
    limiter.recordLoginFailure('1.2.3.4', 'rep@ex.com');

    const blocked = limiter.checkLoginAllowed('1.2.3.4', 'rep@ex.com');
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds >= 59);

    // Different IP still allowed until email-wide spray threshold
    assert.equal(limiter.checkLoginAllowed('9.9.9.9', 'rep@ex.com').allowed, true);

    nowMs += 61_000;
    assert.equal(limiter.checkLoginAllowed('1.2.3.4', 'rep@ex.com').allowed, true);
    limiter.recordLoginSuccess('1.2.3.4', 'rep@ex.com');
    limiter.recordLoginFailure('1.2.3.4', 'rep@ex.com');
    assert.equal(limiter.checkLoginAllowed('1.2.3.4', 'rep@ex.com').allowed, true);
  });
});

describe('Audit Log Redaction', () => {
  it('redacts passwords, tokens, hashes, and nested secrets', () => {
    const redacted = redactSensitiveDetails({
      email: 'a@b.com',
      password: 'PlainPassword1!',
      passwordHash: 'scrypt$...',
      nested: {
        refreshToken: 'rt_secret',
        accessToken: 'jwt_secret',
        authorization: 'Bearer xyz',
        note: 'safe',
      },
    }) as Record<string, unknown>;
    assert.equal(redacted.email, 'a@b.com');
    assert.equal(redacted.password, '[REDACTED]');
    assert.equal(redacted.passwordHash, '[REDACTED]');
    const nested = redacted.nested as Record<string, unknown>;
    assert.equal(nested.refreshToken, '[REDACTED]');
    assert.equal(nested.accessToken, '[REDACTED]');
    assert.equal(nested.authorization, '[REDACTED]');
    assert.equal(nested.note, 'safe');

    const logger = new AuditLogger();
    const entry = logger.record({
      action: 'LOGIN_FAILED',
      actorUserId: 'u-1',
      actorRole: 'FIELD_REPRESENTATIVE',
      outcome: 'FAILED',
      details: { email: 'a@b.com', password: 'secret' },
    });
    assert.equal(entry.details.password, '[REDACTED]');
  });
});

describe('RBAC & Resource-Level Authorization Policy', () => {
  const rep1 = makeActor({ userId: 'rep-1', role: 'FIELD_REPRESENTATIVE' });
  const rep2 = makeActor({ userId: 'rep-2', role: 'FIELD_REPRESENTATIVE' });
  const expertScoped = makeActor({
    userId: 'exp-1',
    role: 'AGRICULTURAL_EXPERT',
    assignedStates: ['River Nile'],
  });
  const expertUnscoped = makeActor({
    userId: 'exp-2',
    role: 'AGRICULTURAL_EXPERT',
    assignedStates: ['Kassala'],
  });
  const admin = makeActor({ userId: 'adm-1', role: 'ADMINISTRATOR' });

  const farmA = makeFarm({
    farmId: 'farm-a',
    state: 'River Nile',
    ownerUserId: 'rep-1',
    assignedExpertUserIds: [],
  });
  const farmB = makeFarm({
    farmId: 'farm-b',
    state: 'Gezira',
    ownerUserId: 'rep-2',
    assignedExpertUserIds: ['exp-2'],
  });

  it('isolates representatives to their own farms and blocks diagnosis authoring', () => {
    assert.equal(canCreateFarm(rep1), true);
    assert.equal(canReadFarm(rep1, farmA), true);
    assert.equal(canUpdateFarm(rep1, farmA), true);
    assert.equal(canRespondToReviewRequest(rep1, farmA), true);

    assert.equal(canReadFarm(rep1, farmB), false);
    assert.equal(canUpdateFarm(rep1, farmB), false);
    assert.equal(canRespondToReviewRequest(rep1, farmB), false);
    assert.equal(canAuthorDiagnosis(rep1, farmA), false);
    assert.equal(canCreateOrCloseReviewRequest(rep1, farmA), false);
    assert.equal(canManageUsers(rep1), false);
    assert.equal(canViewAuditLogs(rep1), false);
  });

  it('restricts experts to assigned states or explicitly assigned farms', () => {
    assert.equal(canReadFarm(expertScoped, farmA), true);
    assert.equal(canAuthorDiagnosis(expertScoped, farmA), true);
    assert.equal(canCreateOrCloseReviewRequest(expertScoped, farmA), true);
    assert.equal(canReadFarm(expertScoped, farmB), false);
    assert.equal(canAuthorDiagnosis(expertScoped, farmB), false);

    assert.equal(canReadFarm(expertUnscoped, farmB), true);
    assert.equal(canAuthorDiagnosis(expertUnscoped, farmB), true);
    assert.equal(canReadFarm(expertUnscoped, farmA), false);

    assert.equal(canCreateFarm(expertScoped), false);
    assert.equal(canUpdateFarm(expertScoped, farmA), false);
    assert.equal(canManageUsers(expertScoped), false);
  });

  it('grants administrators oversight while preserving scientific diagnosis separation', () => {
    assert.equal(canManageUsers(admin), true);
    assert.equal(canViewAuditLogs(admin), true);
    assert.equal(canReadFarm(admin, farmA), true);
    assert.equal(canReadFarm(admin, farmB), true);
    assert.equal(canAuthorDiagnosis(admin, farmA), false);
    assert.equal(canCreateOrCloseReviewRequest(admin, farmA), false);
  });

  it('enforces ownership on device and session management', () => {
    const dev: DeviceRecord = {
      installationId: '550e8400-e29b-41d4-a716-446655440000',
      userId: 'rep-1',
      deviceManufacturer: 'Samsung',
      deviceModel: 'A15',
      androidSdkInt: 34,
      appVersion: '0.6.0',
      status: 'ACTIVE',
      registeredAt: '',
      lastSeenAt: '',
      revokedAt: null,
      revokedByUserId: null,
      revokeReason: null,
    };
    const sess: SessionRecord = {
      sessionId: 's-1',
      userId: 'rep-1',
      installationId: null,
      tokenFamilyId: 'f-1',
      status: 'ACTIVE',
      ipAddress: null,
      userAgent: null,
      createdAt: '',
      lastUsedAt: '',
      expiresAt: '',
      revokedAt: null,
      revokedReason: null,
    };
    assert.equal(canManageDevice(rep1, dev), true);
    assert.equal(canManageDevice(rep2, dev), false);
    assert.equal(canManageDevice(admin, dev), true);
    assert.equal(canManageSession(rep1, sess), true);
    assert.equal(canManageSession(rep2, sess), false);
    assert.equal(canManageSession(admin, sess), true);
  });
});
