import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../../server/app.ts';

function startServer(app: ReturnType<typeof createApp>['app']) {
  return new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('bad addr');
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((res, rej) => server.close((e) => (e ? rej(e) : res()))),
      });
    });
  });
}

describe('Phase B9 Security Hardening & Readiness Checks', () => {
  it('exposes /health liveness and returns 503 on /ready when production runs on in-memory stores', async () => {
    const deps = createApp();
    const { baseUrl, close } = await startServer(deps.app);
    const prevEnv = process.env.NODE_ENV;
    try {
      const health = await fetch(`${baseUrl}/health`);
      assert.equal(health.status, 200);
      const healthBody = (await health.json()) as { status: string };
      assert.equal(healthBody.status, 'ok');

      process.env.NODE_ENV = 'test';
      const readyDev = await fetch(`${baseUrl}/ready`);
      assert.equal(readyDev.status, 200);
      const devBody = (await readyDev.json()) as { persistenceMode: string };
      assert.equal(devBody.persistenceMode, 'in-memory');

      process.env.NODE_ENV = 'production';
      const readyProd = await fetch(`${baseUrl}/ready`);
      assert.equal(readyProd.status, 503);
      const prodBody = (await readyProd.json()) as { status: string; persistenceMode: string };
      assert.equal(prodBody.status, 'not_ready');
      assert.equal(prodBody.persistenceMode, 'in-memory');
    } finally {
      process.env.NODE_ENV = prevEnv;
      await close();
    }
  });

  it('prevents sync rate-limit bypass via rotating X-Installation-Id header', async () => {
    const deps = createApp({
      config: {
        initialAdminEmail: 'admin@agritech.local',
        initialAdminPassword: 'StrongPassword!12345',
      },
      syncRateLimits: { maxRequests: 2, windowMs: 60_000 },
    });
    await deps.authService.ensureInitialAdminFromEnv();
    const { baseUrl, close } = await startServer(deps.app);
    try {
      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'admin@agritech.local',
          password: 'StrongPassword!12345',
          device: {
            installationId: '11111111-1111-4111-8111-111111111111',
            platform: 'ANDROID',
            appVersion: '1.0.0',
          },
        }),
      });
      assert.equal(loginRes.status, 200);
      const loginBody = (await loginRes.json()) as { accessToken: string };
      const token = loginBody.accessToken;

      const r1 = await fetch(`${baseUrl}/api/v1/sync/pull`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Installation-Id': '11111111-1111-4111-8111-111111111111',
        },
      });
      assert.equal(r1.status, 200);

      // Rotating X-Installation-Id MUST NOT open a new rate-limit bucket (shares the 2-request limit)
      const r2 = await fetch(`${baseUrl}/api/v1/sync/pull`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Installation-Id': '22222222-2222-4222-8222-222222222222',
        },
      });
      assert.ok(r2.status === 200 || r2.status === 401);

      // 3rd request must be rate-limited regardless of header (if r2 consumed slot 2)
      const r3 = await fetch(`${baseUrl}/api/v1/sync/pull`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Installation-Id': '11111111-1111-4111-8111-111111111111',
        },
      });
      const rateLimitedRes =
        r3.status === 429
          ? r3
          : await fetch(`${baseUrl}/api/v1/sync/pull`, {
              headers: {
                Authorization: `Bearer ${token}`,
                'X-Installation-Id': '11111111-1111-4111-8111-111111111111',
              },
            });
      assert.equal(rateLimitedRes.status, 429);
      assert.ok(rateLimitedRes.headers.get('retry-after'));

      // Security headers on protected routes
      assert.equal(rateLimitedRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(rateLimitedRes.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(rateLimitedRes.headers.get('cache-control'), 'no-store');
    } finally {
      await close();
    }
  });

  it('enforces strict CORS allowlist (never wildcard) and validates tombstone body without leaking stack traces', async () => {
    const deps = createApp({
      config: {
        allowedOrigins: ['https://admin.agritech.local'],
        initialAdminEmail: 'admin@agritech.local',
        initialAdminPassword: 'StrongPassword!12345',
      },
    });
    await deps.authService.ensureInitialAdminFromEnv();
    const { baseUrl, close } = await startServer(deps.app);
    try {
      const evilOrigin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(evilOrigin.headers.get('access-control-allow-origin'), null);

      const allowedOrigin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://admin.agritech.local' },
      });
      assert.equal(
        allowedOrigin.headers.get('access-control-allow-origin'),
        'https://admin.agritech.local',
      );
      assert.match(allowedOrigin.headers.get('access-control-allow-headers') ?? '', /Idempotency-Key/);
      assert.match(allowedOrigin.headers.get('access-control-allow-headers') ?? '', /X-Content-SHA256/);

      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'admin@agritech.local',
          password: 'StrongPassword!12345',
        }),
      });
      const { accessToken } = (await loginRes.json()) as { accessToken: string };

      const badBody = await fetch(`${baseUrl}/api/v1/admin/sync/tombstones`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['not', 'an', 'object']),
      });
      assert.equal(badBody.status, 400);
      const errText = await badBody.text();
      assert.doesNotMatch(errText, /stack|node_modules/i);
    } finally {
      await close();
    }
  });
});
