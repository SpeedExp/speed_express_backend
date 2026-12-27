import type { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import { AppError } from '../common/errors';
import { sendError } from '../common/response';
import { logger } from '../config/logger';
import { env } from '../config/env';

export function notFoundHandler(req: Request, res: Response): void {
  sendError(res, 404, 'ROUTE_NOT_FOUND', `Endpoint not found: ${req.method} ${req.path}`);
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logger.error({ err, requestId: req.requestId, path: req.originalUrl }, 'Operational 5xx error');
    }
    sendError(res, err.statusCode, err.code, err.message, err.details);
    return;
  }

  // Mongoose duplicate key error
  if (typeof err === 'object' && err !== null && 'code' in err && (err as { code: number }).code === 11000) {
    const keyValue = (err as { keyValue?: Record<string, unknown> }).keyValue ?? {};
    const fields = Object.keys(keyValue).join(', ');
    sendError(
      res,
      409,
      'DUPLICATE_RESOURCE',
      fields ? `A record with this ${fields} already exists.` : 'Duplicate record already exists.',
    );
    return;
  }

  // Mongoose validation / cast errors
  if (err instanceof mongoose.Error.CastError) {
    sendError(res, 400, 'INVALID_ID', `Invalid value for ${err.path}`);
    return;
  }

  if (err instanceof mongoose.Error.ValidationError) {
    const details = Object.values(err.errors).map((e) => ({ field: e.path, message: e.message }));
    sendError(res, 400, 'VALIDATION_ERROR', 'Database validation failed', details);
    return;
  }

  // Unexpected error
  logger.error({ err, requestId: req.requestId, path: req.originalUrl }, 'Unhandled server error');
  const message =
    env.isProduction ? 'Internal server error' : err instanceof Error ? err.message : 'Internal error';
  sendError(res, 500, 'INTERNAL_ERROR', message);
}
