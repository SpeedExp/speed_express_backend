import type { AccountType, AdminPermission, AuthContext, Permission, Role } from '../common/types';

export const ADMIN_PERMISSIONS: AdminPermission[] = [
  'admin:overview',
  'admin:orders',
  'admin:shipments',
  'admin:tickets',
  'admin:rates',
  'admin:barcodes',
  'admin:transactions',
  'admin:wallet_adjust',
  'admin:users',
  'admin:audit',
];

const ADMIN_PERMISSION_SET = new Set<string>(ADMIN_PERMISSIONS);

export function resolveAccountType(user: {
  accountType?: string | null;
  isSuperAdmin?: boolean;
}): AccountType {
  if (user.isSuperAdmin) return 'super_admin';
  if (
    user.accountType === 'super_admin' ||
    user.accountType === 'admin' ||
    user.accountType === 'employee' ||
    user.accountType === 'seller'
  ) {
    return user.accountType;
  }
  return 'seller';
}

export function isPlatformStaff(accountType: AccountType): boolean {
  return accountType === 'super_admin' || accountType === 'admin' || accountType === 'employee';
}

export function sanitizeAdminPermissions(raw?: string[] | null): AdminPermission[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<AdminPermission>();
  for (const perm of raw) {
    if (ADMIN_PERMISSION_SET.has(perm)) {
      seen.add(perm as AdminPermission);
    }
  }
  return Array.from(seen);
}

export function getEffectiveAdminPermissions(
  accountType: AccountType,
  rawPermissions?: string[] | null,
): AdminPermission[] {
  if (accountType === 'super_admin' || accountType === 'admin') {
    return [...ADMIN_PERMISSIONS];
  }
  if (accountType === 'employee') {
    return sanitizeAdminPermissions(rawPermissions);
  }
  return [];
}

export function hasAdminPermission(auth: Pick<AuthContext, 'accountType' | 'adminPermissions'>, perm: AdminPermission): boolean {
  if (auth.accountType === 'super_admin' || auth.accountType === 'admin') return true;
  if (auth.accountType !== 'employee') return false;
  return auth.adminPermissions.includes(perm);
}

export const ALL_PERMISSIONS: Permission[] = [
  'org:read',
  'org:update',
  'team:read',
  'team:manage',
  'pickup:read',
  'pickup:manage',
  'orders:read',
  'orders:write',
  'orders:bulk',
  'shipments:read',
  'shipments:book',
  'shipments:cancel',
  'shipments:update_status',
  'rates:read',
  'tracking:read',
  'ndr:read',
  'ndr:manage',
  'returns:read',
  'returns:manage',
  'wallet:read',
  'wallet:recharge',
  'wallet:adjust',
  'invoices:read',
  'audit:read',
  'dashboard:read',
  'admin:platform',
];

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  super_admin: ALL_PERMISSIONS,
  org_owner: ALL_PERMISSIONS.filter((p) => p !== 'admin:platform' && p !== 'wallet:adjust'),
  admin: ALL_PERMISSIONS.filter(
    (p) => p !== 'admin:platform' && p !== 'wallet:adjust' && p !== 'org:update',
  ),
  manager: [
    'org:read',
    'team:read',
    'pickup:read',
    'pickup:manage',
    'orders:read',
    'orders:write',
    'orders:bulk',
    'shipments:read',
    'shipments:book',
    'shipments:cancel',
    'shipments:update_status',
    'rates:read',
    'tracking:read',
    'ndr:read',
    'ndr:manage',
    'returns:read',
    'returns:manage',
    'wallet:read',
    'invoices:read',
    'dashboard:read',
  ],
  operations: [
    'org:read',
    'pickup:read',
    'orders:read',
    'orders:write',
    'shipments:read',
    'shipments:book',
    'shipments:update_status',
    'rates:read',
    'tracking:read',
    'ndr:read',
    'ndr:manage',
    'returns:read',
    'dashboard:read',
  ],
  finance: [
    'org:read',
    'orders:read',
    'shipments:read',
    'tracking:read',
    'wallet:read',
    'wallet:recharge',
    'invoices:read',
    'audit:read',
    'dashboard:read',
  ],
  support: [
    'org:read',
    'orders:read',
    'shipments:read',
    'tracking:read',
    'ndr:read',
    'ndr:manage',
    'returns:read',
    'returns:manage',
    'dashboard:read',
  ],
};

export function getPermissionsForRole(role: Role): Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasPermission(role: Role, permission: Permission): boolean {
  return getPermissionsForRole(role).includes(permission);
}
