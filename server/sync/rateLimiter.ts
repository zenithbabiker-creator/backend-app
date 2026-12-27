import { AppError } from '../auth/errors.ts';

export interface SyncRateLimitConfig {
  windowMs: number;
  maxRequests: number;
}

/**
 * Bounded sliding-window rate limiter protecting sync push/pull endpoints
 * with explicit Retry-After seconds.
 */
export class SyncRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly now: () => number;

  constructor(
    config?: Partial<SyncRateLimitConfig>,
    now: () => number = () => Date.now(),
  ) {
    this.windowMs = config?.windowMs ?? 60_000;
    this.maxRequests = config?.maxRequests ?? 120;
    this.now = now;
  }

  public consume(key: string): { remaining: number; limit: number } {
    const current = this.now();
    const cutoff = current - this.windowMs;
    const prev = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);

    if (prev.length >= this.maxRequests) {
      const oldest = prev[0];
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + this.windowMs - current) / 1000),
      );
      this.buckets.set(key, prev);
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Synchronization rate limit exceeded. Retry after the indicated delay.',
        { retryAfterSeconds },
      );
    }

    prev.push(current);
    this.buckets.set(key, prev);

    // Opportunistic bound to avoid unbounded memory growth
    if (this.buckets.size > 5_000) {
      for (const [k, stamps] of this.buckets.entries()) {
        if (stamps.every((ts) => ts <= cutoff)) {
          this.buckets.delete(k);
        }
      }
    }

    return {
      remaining: Math.max(0, this.maxRequests - prev.length),
      limit: this.maxRequests,
    };
  }
}
