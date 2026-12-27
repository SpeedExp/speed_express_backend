import Redis from 'ioredis';
import { env } from './env';
import { logger } from './logger';

interface CacheEntry {
  value: string;
  expiresAt: number;
}

/**
 * Unified cache/rate-limit/lock store.
 * Uses Redis in preprod/production (REDIS_ENABLED=true) and gracefully falls back
 * to a bounded in-memory TTL store during local development or Redis outages.
 */
class CacheStore {
  private client: Redis | null = null;
  private ready = false;
  private memory = new Map<string, CacheEntry>();
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor() {
    if (!env.isTest) {
      this.cleanupTimer = setInterval(() => this.pruneMemory(), 60_000);
      this.cleanupTimer.unref();
    }
  }

  async connect(): Promise<void> {
    if (!env.REDIS_ENABLED) {
      logger.info('Redis disabled; using in-memory cache/rate-limit fallback');
      return;
    }

    try {
      this.client = new Redis(env.REDIS_URL, {
        maxRetriesPerRequest: 3,
        enableReadyCheck: true,
        lazyConnect: true,
        retryStrategy(times) {
          if (times > 5) return null;
          return Math.min(times * 500, 3000);
        },
      });

      this.client.on('ready', () => {
        this.ready = true;
        logger.info('Redis connected and ready');
      });

      this.client.on('error', (err) => {
        this.ready = false;
        logger.warn({ err: err.message }, 'Redis error — falling back to memory store');
      });

      this.client.on('end', () => {
        this.ready = false;
      });

      await this.client.connect();
    } catch (err) {
      this.ready = false;
      logger.warn(
        { err: err instanceof Error ? err.message : err },
        'Could not connect to Redis; continuing with in-memory fallback',
      );
    }
  }

  async disconnect(): Promise<void> {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    if (this.client) {
      try {
        await this.client.quit();
      } catch {
        this.client.disconnect();
      }
      this.client = null;
      this.ready = false;
    }
  }

  isRedisReady(): boolean {
    return this.ready && this.client !== null;
  }

  getMode(): 'redis' | 'memory-fallback' {
    return this.isRedisReady() ? 'redis' : 'memory-fallback';
  }

  getClient(): Redis | null {
    return this.isRedisReady() ? this.client : null;
  }

  async get(key: string): Promise<string | null> {
    if (this.isRedisReady() && this.client) {
      try {
        return await this.client.get(key);
      } catch {
        // fallback below
      }
    }
    const entry = this.memory.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.memory.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    if (this.isRedisReady() && this.client) {
      try {
        await this.client.set(key, value, 'EX', ttlSeconds);
        return;
      } catch {
        // fallback below
      }
    }
    if (this.memory.size > 10_000) this.pruneMemory();
    this.memory.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  async setIfNotExists(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    if (this.isRedisReady() && this.client) {
      try {
        const res = await this.client.set(key, value, 'EX', ttlSeconds, 'NX');
        return res === 'OK';
      } catch {
        // fallback below
      }
    }
    const existing = await this.get(key);
    if (existing !== null) return false;
    this.memory.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
    return true;
  }

  async del(key: string): Promise<void> {
    if (this.isRedisReady() && this.client) {
      try {
        await this.client.del(key);
      } catch {
        // continue
      }
    }
    this.memory.delete(key);
  }

  async delByPrefix(prefix: string): Promise<void> {
    if (this.isRedisReady() && this.client) {
      try {
        let cursor = '0';
        do {
          const [nextCursor, keys] = await this.client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 100);
          cursor = nextCursor;
          if (keys.length > 0) await this.client.del(...keys);
        } while (cursor !== '0');
      } catch {
        // fallback below
      }
    }
    for (const key of Array.from(this.memory.keys())) {
      if (key.startsWith(prefix)) this.memory.delete(key);
    }
  }

  async incrementWithWindow(key: string, windowSeconds: number): Promise<{ count: number; ttl: number }> {
    if (this.isRedisReady() && this.client) {
      try {
        const multi = this.client.multi();
        multi.incr(key);
        multi.ttl(key);
        const results = await multi.exec();
        const count = Number(results?.[0]?.[1] ?? 1);
        let ttl = Number(results?.[1]?.[1] ?? -1);
        if (ttl < 0) {
          await this.client.expire(key, windowSeconds);
          ttl = windowSeconds;
        }
        return { count, ttl };
      } catch {
        // fallback below
      }
    }

    const now = Date.now();
    const existing = this.memory.get(key);
    if (!existing || now > existing.expiresAt) {
      this.memory.set(key, { value: '1', expiresAt: now + windowSeconds * 1000 });
      return { count: 1, ttl: windowSeconds };
    }
    const next = Number(existing.value) + 1;
    existing.value = String(next);
    this.memory.set(key, existing);
    return { count: next, ttl: Math.max(1, Math.ceil((existing.expiresAt - now) / 1000)) };
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.set(key, JSON.stringify(value), ttlSeconds);
  }

  private pruneMemory(): void {
    const now = Date.now();
    for (const [key, entry] of this.memory.entries()) {
      if (now > entry.expiresAt) {
        this.memory.delete(key);
      }
    }
  }
}

export const cacheStore = new CacheStore();
