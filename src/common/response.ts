import type { Response, Request } from 'express';

export interface ApiEnvelope<T = unknown> {
  success: boolean;
  data: T | null;
  error: {
    code: string;
    message: string;
    details?: unknown;
  } | null;
  meta?: Record<string, unknown>;
  requestId?: string;
}

export function sendSuccess<T>(
  res: Response,
  data: T,
  statusCode = 200,
  meta?: Record<string, unknown>,
): Response {
  const req = res.req as Request & { requestId?: string };
  const payload: ApiEnvelope<T> = {
    success: true,
    data,
    error: null,
    ...(meta ? { meta } : {}),
    requestId: req?.requestId,
  };
  return res.status(statusCode).json(payload);
}

export function sendError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  details?: unknown,
): Response {
  const req = res.req as Request & { requestId?: string };
  const payload: ApiEnvelope<null> = {
    success: false,
    data: null,
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
    requestId: req?.requestId,
  };
  return res.status(statusCode).json(payload);
}
