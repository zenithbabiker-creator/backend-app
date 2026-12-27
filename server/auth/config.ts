import crypto from 'node:crypto';

export interface RateLimitConfig {
  loginMaxAttemptsPerIp: number;
  loginWindowMs: number;
  loginMaxConsecutiveFailures: number;
  loginLockoutBaseMs: number;
  loginLockoutMaxMs: number;
  refreshMaxAttemptsPerIp: number;
  refreshWindowMs: number;
  bootstrapMaxAttemptsPerIp: number;
  bootstrapWindowMs: number;
  passwordChangeMaxAttempts: number;
  passwordChangeWindowMs: number;
  maxTrackedKeys: number;
}

export interface AuthConfig {
  jwtAccessSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  tokenIssuer: string;
  tokenAudience: string;
  allowedOrigins: string[];
  initialAdminEmail: string | null;
  initialAdminPassword: string | null;
  initialAdminFullName: string;
  scryptN: number;
  scryptR: number;
  scryptP: number;
  rateLimits: RateLimitConfig;
  now: () => number;
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function loadAuthConfig(overrides?: Partial<AuthConfig>): AuthConfig {
  const envSecret = process.env.JWT_ACCESS_SECRET?.trim();
  const jwtAccessSecret =
    overrides?.jwtAccessSecret ??
    (envSecret && envSecret.length >= 32
      ? envSecret
      : crypto.randomBytes(32).toString('base64url'));

  const allowedOrigins =
    overrides?.allowedOrigins ??
    (process.env.ALLOWED_ORIGINS
      ? process.env.ALLOWED_ORIGINS.split(',')
          .map((o) => o.trim())
          .filter(Boolean)
      : []);

  const initialAdminEmail =
    overrides?.initialAdminEmail !== undefined
      ? overrides.initialAdminEmail
      : process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase() || null;

  const initialAdminPassword =
    overrides?.initialAdminPassword !== undefined
      ? overrides.initialAdminPassword
      : process.env.INITIAL_ADMIN_PASSWORD || null;

  return {
    jwtAccessSecret,
    accessTokenTtlSeconds:
      overrides?.accessTokenTtlSeconds ??
      parsePositiveInt(process.env.ACCESS_TOKEN_TTL_SECONDS, 900, 60, 3600),
    refreshTokenTtlSeconds:
      overrides?.refreshTokenTtlSeconds ??
      parsePositiveInt(
        process.env.REFRESH_TOKEN_TTL_SECONDS,
        30 * 24 * 60 * 60,
        300,
        90 * 24 * 60 * 60,
      ),
    tokenIssuer:
      overrides?.tokenIssuer ??
      process.env.TOKEN_ISSUER?.trim() ??
      'app-agri-tech-backend',
    tokenAudience:
      overrides?.tokenAudience ??
      process.env.TOKEN_AUDIENCE?.trim() ??
      'app-agri-tech-clients',
    allowedOrigins,
    initialAdminEmail,
    initialAdminPassword,
    initialAdminFullName:
      overrides?.initialAdminFullName ??
      process.env.INITIAL_ADMIN_FULL_NAME?.trim() ??
      'System Administrator',
    scryptN: overrides?.scryptN ?? 16384,
    scryptR: overrides?.scryptR ?? 8,
    scryptP: overrides?.scryptP ?? 1,
    rateLimits: overrides?.rateLimits ?? {
      loginMaxAttemptsPerIp: 20,
      loginWindowMs: 15 * 60 * 1000,
      loginMaxConsecutiveFailures: 5,
      loginLockoutBaseMs: 15 * 60 * 1000,
      loginLockoutMaxMs: 60 * 60 * 1000,
      refreshMaxAttemptsPerIp: 30,
      refreshWindowMs: 5 * 60 * 1000,
      bootstrapMaxAttemptsPerIp: 5,
      bootstrapWindowMs: 15 * 60 * 1000,
      passwordChangeMaxAttempts: 10,
      passwordChangeWindowMs: 15 * 60 * 1000,
      maxTrackedKeys: 10_000,
    },
    now: overrides?.now ?? (() => Date.now()),
  };
}
