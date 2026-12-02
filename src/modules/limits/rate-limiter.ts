import type Redis from 'ioredis';
import type { Clock } from '../../common/clock';

export const RATE_LIMITER = Symbol('RATE_LIMITER');

// A port: the pipeline depends on this interface, not on Redis.
export interface RateLimiter {
  // Counts one hit. Returns false when the hit goes over the limit.
  hit(key: string, limit: number, windowSeconds: number): Promise<boolean>;
}

const windowKey = (key: string, windowSeconds: number, now: Date) =>
  `${key}:${Math.floor(now.getTime() / 1000 / windowSeconds)}`;

// For tests and single-process local runs. Counts live in this process only.
export class InMemoryRateLimiter implements RateLimiter {
  private readonly counts = new Map<string, number>();

  constructor(private readonly clock: Clock) {}

  async hit(key: string, limit: number, windowSeconds: number): Promise<boolean> {
    const k = windowKey(key, windowSeconds, this.clock());
    const count = (this.counts.get(k) ?? 0) + 1;
    this.counts.set(k, count);
    return count <= limit;
  }
}

// Fixed-window counter shared by every API instance.
export class RedisRateLimiter implements RateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly clock: Clock,
  ) {}

  async hit(key: string, limit: number, windowSeconds: number): Promise<boolean> {
    const k = windowKey(key, windowSeconds, this.clock());
    const count = await this.redis.incr(k);
    if (count === 1) await this.redis.expire(k, windowSeconds * 2);
    return count <= limit;
  }
}
