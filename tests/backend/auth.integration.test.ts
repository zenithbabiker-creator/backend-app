import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createApp, type AppDependencies } from '../../server/app.ts';

interface JsonResponse<T = Record<string, unknown>> {
  status: number;
  headers: Headers;
  body: T;
}

describe('Phase B3 Auth, RBAC, Sessions & Resource Authorization Integration', () => {
  let deps: AppDependencies;
  let server: Server;
  let baseUrl: string;
  let fakeNowMs: number;

  const adminCreds = {
    email: 'admin@agritech.sd',
    fullName: 'Primary Admin',
    password: 'AdminStrong!Password1',
  };

  async function req<T = Record<string, unknown>>(
    path: string,
    options?: {
      method?: string;
      token?: string;
      headers?: Record<string, string>;
      body?: unknown;
    },
  ): Promise<JsonResponse<T>> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...options?.headers,
    };
    if (options?.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    let bodyStr: string | undefined;
    if (options?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      bodyStr = JSON.stringify(options.body);
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method: options?.method ?? 'GET',
      headers,
      body: bodyStr,
    });
    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as T) : ({} as T);
    return { status: res.status, headers: res.headers, body: parsed };
  }

  async function bootstrapAndLoginAdmin(): Promise<{
    accessToken: string;
    refreshToken: string;
    adminUserId: string;
  }> {
    const boot = await req<{ user: { userId: string } }>(
      '/api/v1/auth/bootstrap-admin',
      { method: 'POST', body: adminCreds },
    );
    assert.equal(boot.status, 201);
    const login = await req<{
      accessToken: string;
      refreshToken: string;
      user: { userId: string };
    }>('/api/v1/auth/login', {
      method: 'POST',
      body: { email: adminCreds.email, password: adminCreds.password },
    });
    assert.equal(login.status, 200);
    return {
      accessToken: login.body.accessToken,
      refreshToken: login.body.refreshToken,
      adminUserId: boot.body.user.userId,
    };
  }

  async function createAndLoginUser(
    adminToken: string,
    payload: {
      email: string;
      fullName: string;
      role: 'FIELD_REPRESENTATIVE' | 'AGRICULTURAL_EXPERT' | 'ADMINISTRATOR';
      password: string;
      status?: 'PENDING_ACTIVATION' | 'ACTIVE';
      assignedStates?: string[];
      installationId?: string;
    },
  ) {
    const created = await req<{ user: { userId: string } }>(
      '/api/v1/admin/users',
      {
        method: 'POST',
        token: adminToken,
        body: {
          email: payload.email,
          fullName: payload.fullName,
          role: payload.role,
          password: payload.password,
          status: payload.status ?? 'ACTIVE',
          assignedStates: payload.assignedStates,
        },
      },
    );
    assert.equal(created.status, 201);
    const rawUserStr = JSON.stringify(created.body);
    assert.equal(rawUserStr.includes('passwordHash'), false);

    if ((payload.status ?? 'ACTIVE') !== 'ACTIVE') {
      return { userId: created.body.user.userId, accessToken: '', refreshToken: '', sessionId: '' };
    }

    const login = await req<{
      accessToken: string;
      refreshToken: string;
      sessionId: string;
      user: { userId: string };
    }>('/api/v1/auth/login', {
      method: 'POST',
      body: {
        email: payload.email,
        password: payload.password,
        installationId: payload.installationId,
        deviceManufacturer: 'Samsung',
        deviceModel: 'Galaxy A15',
        androidSdkInt: 34,
        appVersion: '0.6.0-phase6',
      },
    });
    assert.equal(login.status, 200);
    assert.equal(JSON.stringify(login.body).includes('passwordHash'), false);
    assert.equal(JSON.stringify(login.body).includes('tokenHash'), false);
    return {
      userId: created.body.user.userId,
      accessToken: login.body.accessToken,
      refreshToken: login.body.refreshToken,
      sessionId: login.body.sessionId,
    };
  }

  beforeEach(async () => {
    fakeNowMs = Date.UTC(2026, 11, 25, 10, 0, 0);
    deps = createApp({
      config: {
        now: () => fakeNowMs,
        scryptN: 1024,
        scryptR: 8,
        scryptP: 1,
        accessTokenTtlSeconds: 300,
        refreshTokenTtlSeconds: 3600,
        rateLimits: {
          loginMaxAttemptsPerIp: 25,
          loginWindowMs: 15 * 60 * 1000,
          loginMaxConsecutiveFailures: 3,
          loginLockoutBaseMs: 10 * 60 * 1000,
          loginLockoutMaxMs: 30 * 60 * 1000,
          refreshMaxAttemptsPerIp: 30,
          refreshWindowMs: 5 * 60 * 1000,
          bootstrapMaxAttemptsPerIp: 5,
          bootstrapWindowMs: 15 * 60 * 1000,
          passwordChangeMaxAttempts: 5,
          passwordChangeWindowMs: 15 * 60 * 1000,
          maxTrackedKeys: 1000,
        },
      },
    });
    await new Promise<void>((resolve) => {
      server = deps.app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('enforces one-time admin bootstrap and sets security headers without leaking secrets', async () => {
    const statusBefore = await req<{ initialized: boolean }>(
      '/api/v1/auth/bootstrap-status',
    );
    assert.equal(statusBefore.body.initialized, false);
    assert.equal(statusBefore.headers.get('cache-control'), 'no-store');
    assert.equal(statusBefore.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(statusBefore.headers.get('x-request-id'));
    assert.equal(statusBefore.headers.get('access-control-allow-origin'), null);

    const first = await req('/api/v1/auth/bootstrap-admin', {
      method: 'POST',
      body: adminCreds,
    });
    assert.equal(first.status, 201);
    assert.equal(JSON.stringify(first.body).includes('passwordHash'), false);

    const second = await req<{ error: { code: string } }>(
      '/api/v1/auth/bootstrap-admin',
      {
        method: 'POST',
        body: {
          email: 'attacker@agritech.sd',
          fullName: 'Attacker',
          password: 'AttackerPassword!9',
        },
      },
    );
    assert.equal(second.status, 409);
    assert.equal(second.body.error.code, 'BOOTSTRAP_LOCKED');
  });

  it('enforces refresh rotation, reuse detection, logout, and short-lived access token expiry', async () => {
    const admin = await bootstrapAndLoginAdmin();
    const deviceId = '550e8400-e29b-41d4-a716-446655440001';
    const rep = await createAndLoginUser(admin.accessToken, {
      email: 'rep1@agritech.sd',
      fullName: 'Rep One',
      role: 'FIELD_REPRESENTATIVE',
      password: 'RepOneStrong!2026',
      installationId: deviceId,
    });

    // Advance past 5-minute access token TTL
    fakeNowMs += 310_000;
    const expired = await req<{ error: { code: string } }>('/api/v1/auth/me', {
      token: rep.accessToken,
    });
    assert.equal(expired.status, 401);
    assert.equal(expired.body.error.code, 'TOKEN_EXPIRED');

    // Device mismatch rejected on refresh
    const mismatchRefresh = await req<{ error: { code: string } }>(
      '/api/v1/auth/refresh',
      {
        method: 'POST',
        body: {
          refreshToken: rep.refreshToken,
          installationId: '550e8400-e29b-41d4-a716-446655449999',
        },
      },
    );
    assert.equal(mismatchRefresh.status, 401);
    assert.equal(mismatchRefresh.body.error.code, 'DEVICE_MISMATCH');

    // Valid refresh rotates token pair
    const rotated = await req<{
      accessToken: string;
      refreshToken: string;
    }>('/api/v1/auth/refresh', {
      method: 'POST',
      body: { refreshToken: rep.refreshToken, installationId: deviceId },
    });
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.body.refreshToken, rep.refreshToken);

    // Presenting rotated refresh token triggers reuse detection & revokes entire session
    const reuse = await req<{ error: { code: string } }>(
      '/api/v1/auth/refresh',
      {
        method: 'POST',
        body: { refreshToken: rep.refreshToken, installationId: deviceId },
      },
    );
    assert.equal(reuse.status, 401);
    assert.equal(reuse.body.error.code, 'REFRESH_TOKEN_REVOKED');

    // Even the newer rotated refresh token and access token are now revoked
    const afterReuseAccess = await req<{ error: { code: string } }>(
      '/api/v1/auth/me',
      { token: rotated.body.accessToken },
    );
    assert.equal(afterReuseAccess.status, 401);
    assert.equal(afterReuseAccess.body.error.code, 'SESSION_REVOKED');

    const afterReuseRefresh = await req<{ error: { code: string } }>(
      '/api/v1/auth/refresh',
      {
        method: 'POST',
        body: { refreshToken: rotated.body.refreshToken, installationId: deviceId },
      },
    );
    assert.equal(afterReuseRefresh.status, 401);

    // Refresh admin access token (clock advanced past 5-min TTL)
    const adminRefreshed = await req<{ accessToken: string }>(
      '/api/v1/auth/refresh',
      { method: 'POST', body: { refreshToken: admin.refreshToken } },
    );
    assert.equal(adminRefreshed.status, 200);

    // Verify audit captured reuse detection
    const reuseLogs = await req<{ items: Array<{ action: string }> }>(
      '/api/v1/admin/audit-logs?action=REFRESH_TOKEN_REUSE_DETECTED',
      { token: adminRefreshed.body.accessToken },
    );
    assert.equal(reuseLogs.status, 200);
    assert.ok(reuseLogs.body.items.length >= 1);

    // Verify logout via refresh token works even with expired access token
    const login2 = await req<{ accessToken: string; refreshToken: string }>(
      '/api/v1/auth/login',
      {
        method: 'POST',
        body: {
          email: 'rep1@agritech.sd',
          password: 'RepOneStrong!2026',
          installationId: deviceId,
        },
      },
    );
    assert.equal(login2.status, 200);
    const out = await req('/api/v1/auth/logout', {
      method: 'POST',
      body: { refreshToken: login2.body.refreshToken },
    });
    assert.equal(out.status, 204);
    const meAfterLogout = await req<{ error: { code: string } }>(
      '/api/v1/auth/me',
      { token: login2.body.accessToken },
    );
    assert.equal(meAfterLogout.status, 401);
  });

  it('enforces account activation, suspension, deactivation, and last-admin protection', async () => {
    const admin = await bootstrapAndLoginAdmin();

    // Admin cannot suspend or deactivate self / last active admin
    const selfSuspend = await req('/api/v1/admin/users/' + admin.adminUserId + '/suspend', {
      method: 'POST',
      token: admin.accessToken,
    });
    assert.equal(selfSuspend.status, 409);

    // Pending activation account cannot log in
    const pending = await createAndLoginUser(admin.accessToken, {
      email: 'pending@agritech.sd',
      fullName: 'Pending Rep',
      role: 'FIELD_REPRESENTATIVE',
      password: 'PendingStrong!2026',
      status: 'PENDING_ACTIVATION',
    });
    const loginPending = await req<{ error: { code: string } }>(
      '/api/v1/auth/login',
      {
        method: 'POST',
        body: { email: 'pending@agritech.sd', password: 'PendingStrong!2026' },
      },
    );
    assert.equal(loginPending.status, 403);
    assert.equal(loginPending.body.error.code, 'ACCOUNT_INACTIVE');

    // Wrong password on pending account still returns INVALID_CREDENTIALS (no status leak)
    const badPwPending = await req<{ error: { code: string } }>(
      '/api/v1/auth/login',
      {
        method: 'POST',
        body: { email: 'pending@agritech.sd', password: 'WrongPassword!99' },
      },
    );
    assert.equal(badPwPending.status, 401);
    assert.equal(badPwPending.body.error.code, 'INVALID_CREDENTIALS');

    // Activate then login
    const act = await req('/api/v1/admin/users/' + pending.userId + '/activate', {
      method: 'POST',
      token: admin.accessToken,
      body: { reason: 'Field onboarding completed' },
    });
    assert.equal(act.status, 200);
    const loginActive = await req<{ accessToken: string }>('/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'pending@agritech.sd', password: 'PendingStrong!2026' },
    });
    assert.equal(loginActive.status, 200);

    // Suspend revokes live access token immediately
    const susp = await req('/api/v1/admin/users/' + pending.userId + '/suspend', {
      method: 'POST',
      token: admin.accessToken,
      body: { reason: 'Security review' },
    });
    assert.equal(susp.status, 200);
    const meSuspended = await req<{ error: { code: string } }>('/api/v1/auth/me', {
      token: loginActive.body.accessToken,
    });
    assert.equal(meSuspended.status, 401);
    assert.equal(meSuspended.body.error.code, 'SESSION_REVOKED');

    // Deactivate is terminal (cannot reactivate)
    const deact = await req('/api/v1/admin/users/' + pending.userId + '/deactivate', {
      method: 'POST',
      token: admin.accessToken,
    });
    assert.equal(deact.status, 200);
    const reactivate = await req(
      '/api/v1/admin/users/' + pending.userId + '/activate',
      { method: 'POST', token: admin.accessToken },
    );
    assert.equal(reactivate.status, 409);
  });

  it('enforces brute-force rate limiting with Retry-After and consistent error envelope', async () => {
    await bootstrapAndLoginAdmin();

    for (let i = 0; i < 3; i++) {
      const fail = await req<{ error: { code: string } }>('/api/v1/auth/login', {
        method: 'POST',
        body: { email: adminCreds.email, password: `WrongPass!${i}abc` },
      });
      assert.equal(fail.status, 401);
      assert.equal(fail.body.error.code, 'INVALID_CREDENTIALS');
    }

    // 4th attempt is locked out even with the CORRECT password
    const locked = await req<{
      error: { code: string; retryAfterSeconds: number; requestId: string };
    }>('/api/v1/auth/login', {
      method: 'POST',
      body: { email: adminCreds.email, password: adminCreds.password },
    });
    assert.equal(locked.status, 429);
    assert.equal(locked.body.error.code, 'RATE_LIMITED');
    assert.ok(locked.headers.get('retry-after'));
    assert.ok(locked.body.error.retryAfterSeconds > 0);
    assert.ok(locked.body.error.requestId);
  });

  it('enforces device registration ownership and revocation', async () => {
    const admin = await bootstrapAndLoginAdmin();
    const rep1Device = '550e8400-e29b-41d4-a716-446655440010';
    const rep1 = await createAndLoginUser(admin.accessToken, {
      email: 'devrep1@agritech.sd',
      fullName: 'Dev Rep 1',
      role: 'FIELD_REPRESENTATIVE',
      password: 'DevRepOne!2026',
      installationId: rep1Device,
    });
    const rep2 = await createAndLoginUser(admin.accessToken, {
      email: 'devrep2@agritech.sd',
      fullName: 'Dev Rep 2',
      role: 'FIELD_REPRESENTATIVE',
      password: 'DevRepTwo!2026',
    });

    // Rep 2 cannot register or revoke Rep 1's device
    const hijack = await req('/api/v1/devices/register', {
      method: 'POST',
      token: rep2.accessToken,
      body: { installationId: rep1Device, deviceModel: 'Evil' },
    });
    assert.equal(hijack.status, 403);

    const foreignRevoke = await req(`/api/v1/devices/${rep1Device}/revoke`, {
      method: 'POST',
      token: rep2.accessToken,
    });
    assert.equal(foreignRevoke.status, 403);

    // Header X-Installation-Id mismatch on token-bound session is rejected
    const spoofedHeader = await req<{ error: { code: string } }>(
      '/api/v1/auth/me',
      {
        token: rep1.accessToken,
        headers: { 'X-Installation-Id': '550e8400-e29b-41d4-a716-446655440099' },
      },
    );
    assert.equal(spoofedHeader.status, 401);
    assert.equal(spoofedHeader.body.error.code, 'DEVICE_MISMATCH');

    // Admin revokes Rep 1's device -> session immediately revoked and login blocked
    const revoked = await req(`/api/v1/admin/devices/${rep1Device}/revoke`, {
      method: 'POST',
      token: admin.accessToken,
      body: { reason: 'Tablet lost' },
    });
    assert.equal(revoked.status, 200);

    const afterRevoke = await req('/api/v1/auth/me', { token: rep1.accessToken });
    assert.equal(afterRevoke.status, 401);

    const reloginRevoked = await req<{ error: { code: string } }>(
      '/api/v1/auth/login',
      {
        method: 'POST',
        body: {
          email: 'devrep1@agritech.sd',
          password: 'DevRepOne!2026',
          installationId: rep1Device,
        },
      },
    );
    assert.equal(reloginRevoked.status, 401);
    assert.equal(reloginRevoked.body.error.code, 'DEVICE_REVOKED');
  });

  it('enforces RBAC, resource ownership, expert scoping, and ignores spoofed client IDs/roles', async () => {
    const admin = await bootstrapAndLoginAdmin();
    const rep1 = await createAndLoginUser(admin.accessToken, {
      email: 'r1@agritech.sd',
      fullName: 'Rep One',
      role: 'FIELD_REPRESENTATIVE',
      password: 'RepOneStrong!2026',
    });
    const rep2 = await createAndLoginUser(admin.accessToken, {
      email: 'r2@agritech.sd',
      fullName: 'Rep Two',
      role: 'FIELD_REPRESENTATIVE',
      password: 'RepTwoStrong!2026',
    });
    const expertRN = await createAndLoginUser(admin.accessToken, {
      email: 'exp-rn@agritech.sd',
      fullName: 'Expert River Nile',
      role: 'AGRICULTURAL_EXPERT',
      password: 'ExpertStrong!2026',
      assignedStates: ['River Nile'],
    });
    const expertOther = await createAndLoginUser(admin.accessToken, {
      email: 'exp-other@agritech.sd',
      fullName: 'Expert Kassala',
      role: 'AGRICULTURAL_EXPERT',
      password: 'ExpertOther!2026',
      assignedStates: ['Kassala'],
    });

    // Unauthenticated rejected
    const unauth = await req('/api/v1/field/farms');
    assert.equal(unauth.status, 401);

    // Rep 1 creates farm trying to spoof ownerUserId/employeeId/role -> server MUST force rep1.userId
    const createdFarm = await req<{ farm: { farmId: string; ownerUserId: string } }>(
      '/api/v1/field/farms',
      {
        method: 'POST',
        token: rep1.accessToken,
        body: {
          farmNameOrCode: 'Atbara Potato 1',
          state: 'River Nile',
          locality: 'Atbara',
          ownerUserId: rep2.userId,
          employeeId: rep2.userId,
          role: 'ADMINISTRATOR',
        },
      },
    );
    assert.equal(createdFarm.status, 201);
    const farmId = createdFarm.body.farm.farmId;
    assert.equal(createdFarm.body.farm.ownerUserId, rep1.userId);

    // Rep 2 denied access to Rep 1's farm
    assert.equal(
      (await req(`/api/v1/field/farms/${farmId}`, { token: rep2.accessToken })).status,
      403,
    );
    assert.equal(
      (
        await req(`/api/v1/field/farms/${farmId}`, {
          method: 'PATCH',
          token: rep2.accessToken,
          body: { notes: 'tamper' },
        })
      ).status,
      403,
    );

    // Rep 1 denied admin & expert routes
    assert.equal(
      (await req('/api/v1/admin/users', { token: rep1.accessToken })).status,
      403,
    );
    assert.equal(
      (await req('/api/v1/expert/cases', { token: rep1.accessToken })).status,
      403,
    );
    assert.equal(
      (
        await req(`/api/v1/expert/cases/${farmId}/diagnoses`, {
          method: 'POST',
          token: rep1.accessToken,
          body: { visitId: 'v-1', diagnosisStatus: 'CONFIRMED' },
        })
      ).status,
      403,
    );

    // Admin denied scientific diagnosis authoring
    assert.equal(
      (
        await req(`/api/v1/expert/cases/${farmId}/diagnoses`, {
          method: 'POST',
          token: admin.accessToken,
          body: { visitId: 'v-1', diagnosisStatus: 'CONFIRMED' },
        })
      ).status,
      403,
    );

    // Out-of-scope expert denied case and diagnosis
    assert.equal(
      (await req(`/api/v1/expert/cases/${farmId}`, { token: expertOther.accessToken }))
        .status,
      403,
    );
    assert.equal(
      (
        await req(`/api/v1/expert/cases/${farmId}/diagnoses`, {
          method: 'POST',
          token: expertOther.accessToken,
          body: { visitId: 'v-1', diagnosisStatus: 'SUSPECTED' },
        })
      ).status,
      403,
    );

    // Assigned expert (River Nile) allowed & server forces expertUserId from token (ignores spoofed expertId)
    const diag = await req<{ diagnosis: { expertUserId: string } }>(
      `/api/v1/expert/cases/${farmId}/diagnoses`,
      {
        method: 'POST',
        token: expertRN.accessToken,
        body: {
          visitId: '01941234-0000-7000-8000-000000000001',
          diagnosisStatus: 'SUSPECTED',
          conditionCategory: 'DISEASE',
          expertId: expertOther.userId,
        },
      },
    );
    assert.equal(diag.status, 201);
    assert.equal(diag.body.diagnosis.expertUserId, expertRN.userId);

    // Expert creates review request; Rep 2 denied responding; Rep 1 allowed; closed request returns 409
    const rr = await req<{ reviewRequest: { requestId: string } }>(
      `/api/v1/expert/cases/${farmId}/review-requests`,
      {
        method: 'POST',
        token: expertRN.accessToken,
        body: {
          visitId: '01941234-0000-7000-8000-000000000001',
          requestedDetails: 'Please upload closer stem photo.',
        },
      },
    );
    assert.equal(rr.status, 201);
    const requestId = rr.body.reviewRequest.requestId;

    assert.equal(
      (
        await req(`/api/v1/field/review-requests/${requestId}/respond`, {
          method: 'POST',
          token: rep2.accessToken,
          body: { repResponseText: 'Unauthorized response' },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await req(`/api/v1/field/review-requests/${requestId}/respond`, {
          method: 'POST',
          token: rep1.accessToken,
          body: { repResponseText: 'Stem photo captured.' },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await req(`/api/v1/expert/review-requests/${requestId}/close`, {
          method: 'POST',
          token: expertRN.accessToken,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await req(`/api/v1/field/review-requests/${requestId}/respond`, {
          method: 'POST',
          token: rep1.accessToken,
          body: { repResponseText: 'Too late response' },
        })
      ).status,
      409,
    );

    // Admin assigns Kassala expert specifically to farm -> now allowed!
    assert.equal(
      (
        await req('/api/v1/admin/assignments/expert', {
          method: 'POST',
          token: admin.accessToken,
          body: { farmId, expertUserId: expertOther.userId },
        })
      ).status,
      200,
    );
    assert.equal(
      (await req(`/api/v1/expert/cases/${farmId}`, { token: expertOther.accessToken }))
        .status,
      200,
    );

    // Rep cannot revoke another user's session
    assert.equal(
      (
        await req(`/api/v1/auth/sessions/${rep2.sessionId}`, {
          method: 'DELETE',
          token: rep1.accessToken,
        })
      ).status,
      403,
    );

    // Admin audit log captures denials and sensitive events with zero leaked secrets
    const auditRes = await req<{ items: unknown[] }>(
      '/api/v1/admin/audit-logs?limit=200',
      { token: admin.accessToken },
    );
    assert.equal(auditRes.status, 200);
    const auditDump = JSON.stringify(auditRes.body);
    assert.equal(auditDump.includes('RepOneStrong!2026'), false);
    assert.equal(auditDump.includes('passwordHash'), false);
    assert.equal(auditDump.includes(rep1.refreshToken), false);
    assert.ok(auditRes.body.items.length >= 10);
  });

  it('invalidates active sessions immediately on password change and admin role change', async () => {
    const admin = await bootstrapAndLoginAdmin();
    const user = await createAndLoginUser(admin.accessToken, {
      email: 'pwchange@agritech.sd',
      fullName: 'PW User',
      role: 'FIELD_REPRESENTATIVE',
      password: 'OldPassword!2026',
    });

    const changed = await req('/api/v1/auth/change-password', {
      method: 'POST',
      token: user.accessToken,
      body: {
        currentPassword: 'OldPassword!2026',
        newPassword: 'NewPassword!2027',
      },
    });
    assert.equal(changed.status, 200);

    // Old access token & refresh token immediately invalid
    assert.equal(
      (await req('/api/v1/auth/me', { token: user.accessToken })).status,
      401,
    );
    assert.equal(
      (
        await req('/api/v1/auth/refresh', {
          method: 'POST',
          body: { refreshToken: user.refreshToken },
        })
      ).status,
      401,
    );

    // New password works
    const relogin = await req<{ accessToken: string }>('/api/v1/auth/login', {
      method: 'POST',
      body: { email: 'pwchange@agritech.sd', password: 'NewPassword!2027' },
    });
    assert.equal(relogin.status, 200);

    // Admin role change immediately revokes prior session
    const roleChange = await req(`/api/v1/admin/users/${user.userId}`, {
      method: 'PATCH',
      token: admin.accessToken,
      body: { role: 'AGRICULTURAL_EXPERT', assignedStates: ['Gezira'] },
    });
    assert.equal(roleChange.status, 200);
    assert.equal(
      (await req('/api/v1/auth/me', { token: relogin.body.accessToken })).status,
      401,
    );
  });
});
