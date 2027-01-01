import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';
import { sha256 } from '../common/crypto';
import { Errors } from '../common/errors';
import type { AdminPermission, AuthContext, Permission } from '../common/types';
import {
  getEffectiveAdminPermissions,
  getPermissionsForRole,
  hasAdminPermission,
  hasPermission,
  isPlatformStaff,
  resolveAccountType,
} from '../permissions/rbac';
import { Session } from '../models/Session';
import { User } from '../models/User';
import { Membership } from '../models/Membership';
import { Organization } from '../models/Organization';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function extractSessionToken(req: Request): string | null {
  const cookieToken = req.cookies?.[env.SESSION_COOKIE_NAME];
  if (cookieToken && typeof cookieToken === 'string') return cookieToken;

  const authHeader = req.header('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  return null;
}

export function setSessionCookie(res: Response, token: string, expiresAt: Date): void {
  res.cookie(env.SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: env.isProduction || env.isPreprod,
    sameSite: env.isProduction || env.isPreprod ? 'none' : 'lax',
    path: '/',
    expires: expiresAt,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(env.SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: env.isProduction || env.isPreprod,
    sameSite: env.isProduction || env.isPreprod ? 'none' : 'lax',
    path: '/',
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  });
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const rawToken = extractSessionToken(req);
    if (!rawToken) {
      return next(Errors.unauthorized('Please sign in to continue'));
    }

    const tokenHash = sha256(rawToken);
    const session = await Session.findOne({ tokenHash }).lean();

    if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
      return next(Errors.unauthorized('Session expired or revoked. Please sign in again.'));
    }

    const [user, org, membership] = await Promise.all([
      User.findById(session.userId).lean(),
      Organization.findById(session.activeOrganizationId).lean(),
      Membership.findOne({
        userId: session.userId,
        organizationId: session.activeOrganizationId,
        status: 'active',
      }).lean(),
    ]);

    if (!user || user.status !== 'active') {
      return next(Errors.forbidden('Your account is not active or has been suspended', 'ACCOUNT_INACTIVE'));
    }

    if (!org || org.status === 'suspended') {
      return next(Errors.forbidden('Your organization workspace is suspended', 'ORG_SUSPENDED'));
    }

    const accountType = resolveAccountType(user);
    const adminPermissions = getEffectiveAdminPermissions(accountType, user.adminPermissions);
    const superAdmin = accountType === 'super_admin';

    if (!membership && !isPlatformStaff(accountType)) {
      return next(Errors.forbidden('You do not have active membership in this organization', 'NO_MEMBERSHIP'));
    }

    const effectiveRole = superAdmin ? 'super_admin' : (membership?.role ?? 'support');
    req.auth = {
      sessionId: String(session._id),
      userId: String(user._id),
      email: user.email,
      name: user.name,
      phone: user.phone || '',
      isSuperAdmin: superAdmin,
      accountType,
      adminPermissions,
      organizationId: String(org._id),
      organizationName: org.name,
      organizationSlug: org.slug,
      role: effectiveRole,
      membershipId: membership ? String(membership._id) : accountType,
      permissions: getPermissionsForRole(effectiveRole),
    };

    // Non-blocking heartbeat update
    const staleThreshold = Date.now() - 5 * 60 * 1000;
    if (new Date(session.lastSeenAt).getTime() < staleThreshold) {
      Session.updateOne({ _id: session._id }, { $set: { lastSeenAt: new Date() } }).catch(() => {});
    }

    next();
  } catch (err) {
    next(err);
  }
}

export function requirePermission(...permissions: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) return next(Errors.unauthorized());
    if (req.auth.isSuperAdmin) return next();

    const allowed = permissions.every((perm) => hasPermission(req.auth!.role, perm));
    if (!allowed) {
      return next(
        Errors.forbidden(
          `Missing required permission: ${permissions.join(', ')}`,
          'INSUFFICIENT_PERMISSION',
        ),
      );
    }
    next();
  };
}

export function requireSuperAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) return next(Errors.unauthorized());
  if (req.auth.accountType !== 'super_admin') {
    return next(Errors.forbidden('Super Admin access required', 'SUPER_ADMIN_ONLY'));
  }
  next();
}

export function requireAdminAccess(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) return next(Errors.unauthorized());
  if (!isPlatformStaff(req.auth.accountType)) {
    return next(Errors.forbidden('Admin or employee access required', 'ADMIN_ACCESS_REQUIRED'));
  }
  next();
}

export function requireAdminOrSuperAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth) return next(Errors.unauthorized());
  if (req.auth.accountType !== 'super_admin' && req.auth.accountType !== 'admin') {
    return next(Errors.forbidden('Admin or Super Admin access required', 'ADMIN_ONLY'));
  }
  next();
}

export function requireAdminPermission(...permissions: AdminPermission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) return next(Errors.unauthorized());
    if (!isPlatformStaff(req.auth.accountType)) {
      return next(Errors.forbidden('Admin or employee access required', 'ADMIN_ACCESS_REQUIRED'));
    }
    const allowed = permissions.every((perm) => hasAdminPermission(req.auth!, perm));
    if (!allowed) {
      return next(
        Errors.forbidden(
          `Your employee account does not have permission: ${permissions.join(', ')}`,
          'ADMIN_PERMISSION_DENIED',
        ),
      );
    }
    next();
  };
}

export function requireAnyAdminPermission(...permissions: AdminPermission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) return next(Errors.unauthorized());
    if (!isPlatformStaff(req.auth.accountType)) {
      return next(Errors.forbidden('Admin or employee access required', 'ADMIN_ACCESS_REQUIRED'));
    }
    const allowed = permissions.some((perm) => hasAdminPermission(req.auth!, perm));
    if (!allowed) {
      return next(
        Errors.forbidden(
          `Your employee account does not have any required permission: ${permissions.join(' or ')}`,
          'ADMIN_PERMISSION_DENIED',
        ),
      );
    }
    next();
  };
}
