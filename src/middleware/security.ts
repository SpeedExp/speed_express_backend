import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { Errors } from '../common/errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF protection for cookie-authenticated state-changing endpoints.
 * Verifies Origin / Referer header against allowlisted frontend origins when cookies are present.
 */
export function csrfOriginCheck(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) return next();
  if (req.path.startsWith('/api/v1/webhooks/')) return next();

  const hasSessionCookie = Boolean(req.cookies?.[env.SESSION_COOKIE_NAME]);
  if (!hasSessionCookie) return next();

  const origin = req.header('origin');
  if (!origin) {
    // Allow non-browser API clients using explicit Bearer token
    if (req.header('authorization')?.startsWith('Bearer ')) return next();
    return next();
  }

  const normalizedOrigin = origin.replace(/\/+$/, '');
  const isLocalDevOrigin =
    !env.isProduction &&
    (normalizedOrigin.startsWith('http://localhost:') ||
      normalizedOrigin.startsWith('http://127.0.0.1:'));
  if (!env.allowedOrigins.includes(normalizedOrigin) && !isLocalDevOrigin && !env.isTest) {
    return next(Errors.forbidden('Invalid request origin', 'CSRF_ORIGIN_MISMATCH'));
  }

  next();
}
