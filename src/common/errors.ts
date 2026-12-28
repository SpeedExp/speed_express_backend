import type { Permission, Role } from './types';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly isOperational: boolean;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: unknown,
    isOperational = true,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = isOperational;
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

export const Errors = {
  badRequest: (message: string, details?: unknown, code = 'BAD_REQUEST') =>
    new AppError(400, code, message, details),
  validation: (details: unknown, message = 'Validation failed') =>
    new AppError(400, 'VALIDATION_ERROR', message, details),
  unauthorized: (message = 'Authentication required', code = 'UNAUTHORIZED') =>
    new AppError(401, code, message),
  forbidden: (message = 'You do not have permission to perform this action', code = 'FORBIDDEN') =>
    new AppError(403, code, message),
  notFound: (resource = 'Resource', code = 'NOT_FOUND') =>
    new AppError(404, code, `${resource} not found`),
  conflict: (message: string, code = 'CONFLICT') => new AppError(409, code, message),
  tooManyRequests: (message = 'Too many requests. Please slow down.', retryAfter?: number) =>
    new AppError(429, 'RATE_LIMITED', message, retryAfter ? { retryAfterSeconds: retryAfter } : undefined),
  insufficientFunds: (available: number, required: number) =>
    new AppError(
      402,
      'INSUFFICIENT_WALLET_BALANCE',
      `Insufficient wallet balance. Available ₹${available.toFixed(2)}, required ₹${required.toFixed(2)}.`,
      { available, required },
    ),
  invalidTransition: (from: string, to: string) =>
    new AppError(
      422,
      'INVALID_STATE_TRANSITION',
      `Cannot transition shipment status from "${from}" to "${to}".`,
      { from, to },
    ),
  internal: (message = 'An unexpected server error occurred') =>
    new AppError(500, 'INTERNAL_ERROR', message, undefined, false),
};

export type { Permission, Role };
