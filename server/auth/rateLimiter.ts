import type { RateLimitConfig } from './config.ts';

interface WindowEntry {
  timestamps: number[];
}

interface FailureEntry {
  consecutiveFailures: number;
  lockUntilMs: number;
  lastFailureMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Bounded in-memory sliding-window rate limiter and exponential failed-login lockout tracker.
 */
export class AuthRateLimiter {
  private readonly windows = new Map<string, WindowEntry>();
  private readonly failures = new Map<string, FailureEntry>();
  private readonly config: RateLimitConfig;
  private readonly now: () => number;

  constructor(config: RateLimitConfig, now: () => number = () => Date.now()) {
    this.config = config;
    this.now = now;
  }

  public checkWindow(
    bucket: string,
    key: string,
    maxAttempts: number,
    windowMs: number,
  ): RateLimitDecision {
    const nowMs = this.now();
    const mapKey = `${bucket}:${key}`;
    this.pruneIfNeeded(nowMs);

    const existing = this.windows.get(mapKey);
    const cutoff = nowMs - windowMs;
    const active = existing
      ? existing.timestamps.filter((ts) => ts > cutoff)
      : [];

    if (active.length >= maxAttempts) {
      const oldest = active[0];
      const retryAfterMs = Math.max(1000, oldest + windowMs - nowMs);
      this.windows.set(mapKey, { timestamps: active });
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    active.push(nowMs);
    this.windows.set(mapKey, { timestamps: active });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  public checkLoginAllowed(ipKey: string, email: string): RateLimitDecision {
    const nowMs = this.now();
    this.pruneIfNeeded(nowMs);

    const pairKey = `pair:${ipKey}:${email}`;
    const pairEntry = this.failures.get(pairKey);
    if (pairEntry && pairEntry.lockUntilMs > nowMs) {
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil((pairEntry.lockUntilMs - nowMs) / 1000),
      };
    }

    const emailKey = `email:${email}`;
    const emailEntry = this.failures.get(emailKey);
    if (emailEntry && emailEntry.lockUntilMs > nowMs) {
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil((emailEntry.lockUntilMs - nowMs) / 1000),
      };
    }

    return this.checkWindow(
      'login-ip',
      ipKey,
      this.config.loginMaxAttemptsPerIp,
      this.config.loginWindowMs,
    );
  }

  public recordLoginFailure(ipKey: string, email: string): void {
    const nowMs = this.now();
    this.pruneIfNeeded(nowMs);

    this.bumpFailure(
      `pair:${ipKey}:${email}`,
      this.config.loginMaxConsecutiveFailures,
      nowMs,
    );
    // Higher threshold for email-wide distributed spray protection
    this.bumpFailure(
      `email:${email}`,
      this.config.loginMaxConsecutiveFailures * 3,
      nowMs,
    );
  }

  public recordLoginSuccess(ipKey: string, email: string): void {
    this.failures.delete(`pair:${ipKey}:${email}`);
    this.failures.delete(`email:${email}`);
  }

  public checkRefreshAllowed(ipKey: string): RateLimitDecision {
    return this.checkWindow(
      'refresh-ip',
      ipKey,
      this.config.refreshMaxAttemptsPerIp,
      this.config.refreshWindowMs,
    );
  }

  public checkBootstrapAllowed(ipKey: string): RateLimitDecision {
    return this.checkWindow(
      'bootstrap-ip',
      ipKey,
      this.config.bootstrapMaxAttemptsPerIp,
      this.config.bootstrapWindowMs,
    );
  }

  public checkPasswordChangeAllowed(userKey: string): RateLimitDecision {
    return this.checkWindow(
      'pw-change',
      userKey,
      this.config.passwordChangeMaxAttempts,
      this.config.passwordChangeWindowMs,
    );
  }

  private bumpFailure(key: string, threshold: number, nowMs: number): void {
    const existing = this.failures.get(key);
    const expiredWindow =
      existing && nowMs - existing.lastFailureMs > this.config.loginLockoutMaxMs;
    const count =
      !existing || expiredWindow ? 1 : existing.consecutiveFailures + 1;

    let lockUntilMs = 0;
    if (count >= threshold) {
      const exponent = Math.min(4, count - threshold);
      const duration = Math.min(
        this.config.loginLockoutMaxMs,
        this.config.loginLockoutBaseMs * Math.pow(2, exponent),
      );
      lockUntilMs = nowMs + duration;
    }

    this.failures.set(key, {
      consecutiveFailures: count,
      lockUntilMs,
      lastFailureMs: nowMs,
    });
  }

  private pruneIfNeeded(nowMs: number): void {
    const total = this.windows.size + this.failures.size;
    if (total < this.config.maxTrackedKeys) return;

    const maxWindow = Math.max(
      this.config.loginWindowMs,
      this.config.refreshWindowMs,
      this.config.bootstrapWindowMs,
      this.config.passwordChangeWindowMs,
    );
    for (const [k, v] of this.windows) {
      const filtered = v.timestamps.filter((ts) => ts > nowMs - maxWindow);
      if (filtered.length === 0) this.windows.delete(k);
      else v.timestamps = filtered;
    }
    for (const [k, v] of this.failures) {
      if (
        v.lockUntilMs <= nowMs &&
        nowMs - v.lastFailureMs > this.config.loginLockoutMaxMs
      ) {
        this.failures.delete(k);
      }
    }
    // Hard cap safety if still overflowing
    if (this.windows.size + this.failures.size >= this.config.maxTrackedKeys) {
      const oldestWin = this.windows.keys().next().value;
      if (oldestWin !== undefined) this.windows.delete(oldestWin);
    }
  }
}
