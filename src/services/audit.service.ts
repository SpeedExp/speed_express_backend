import type { Request } from 'express';
import { AuditLog } from '../models/AuditLog';
import { logger } from '../config/logger';

export interface AuditInput {
  actorId?: string | null;
  actorEmail?: string;
  organizationId?: string | null;
  action: string;
  resource: string;
  resourceId?: string;
  outcome?: 'success' | 'failure' | 'denied';
  req?: Request;
  metadata?: Record<string, unknown>;
}

export async function recordAudit(input: AuditInput): Promise<void> {
  try {
    await AuditLog.create({
      actorId: input.actorId || null,
      actorEmail: input.actorEmail || '',
      organizationId: input.organizationId || null,
      action: input.action,
      resource: input.resource,
      resourceId: input.resourceId || '',
      outcome: input.outcome || 'success',
      ipAddress: input.req?.ip || '',
      userAgent: (input.req?.header('user-agent') || '').slice(0, 300),
      requestId: input.req?.requestId || '',
      metadata: input.metadata || {},
    });
  } catch (err) {
    logger.warn({ err, action: input.action }, 'Failed to write audit log');
  }
}
