import type { NextFunction, Request, Response } from 'express';
import { cacheStore } from '../config/redis';
import { Errors } from '../common/errors';
import { env } from '../config/env';

interface RateLimitOptions {
  keyPrefix: string;
  maxRequests: number;
  windowSeconds: number;
  keyGenerator?: (req: Request) => string;
}

export function rateLimit(options: RateLimitOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (env.isTest) return next();

    const identifier = options.keyGenerator
      ? options.keyGenerator(req)
      : req.ip || req.socket.remoteAddress || 'unknown';
    const key = `rl:${options.keyPrefix}:${identifier}`;

    try {
      const { count, ttl } = await cacheStore.incrementWithWindow(key, options.windowSeconds);
      const remaining = Math.max(0, options.maxRequests - count);

      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(remaining));
      res.setHeader('X-RateLimit-Reset', String(ttl));

      if (count > options.maxRequests) {
        res.setHeader('Retry-After', String(ttl));
        return next(
          Errors.tooManyRequests(
            `Rate limit exceeded. Try again in ${ttl} seconds.`,
            ttl,
          ),
        );
      }
      next();
    } catch {
      // Fail open on rate limiter backend error to avoid total outage
      next();
    }
  };
}
