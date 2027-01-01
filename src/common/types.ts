export type AccountType = 'super_admin' | 'admin' | 'employee' | 'seller';

export type AdminPermission =
  | 'admin:overview'
  | 'admin:orders'
  | 'admin:shipments'
  | 'admin:tickets'
  | 'admin:rates'
  | 'admin:barcodes'
  | 'admin:transactions'
  | 'admin:wallet_adjust'
  | 'admin:users'
  | 'admin:audit';

export type Role =
  | 'super_admin'
  | 'org_owner'
  | 'admin'
  | 'manager'
  | 'operations'
  | 'finance'
  | 'support';

export type UserStatus = 'pending_verification' | 'active' | 'suspended';
export type OrgStatus = 'active' | 'suspended' | 'pending_kyc';
export type OrgPlan = 'starter' | 'growth' | 'enterprise';
export type MembershipStatus = 'active' | 'invited' | 'suspended';

export interface AuthContext {
  sessionId: string;
  userId: string;
  email: string;
  name: string;
  phone: string;
  isSuperAdmin: boolean;
  accountType: AccountType;
  adminPermissions: AdminPermission[];
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  role: Role;
  membershipId: string;
  permissions: Permission[];
}

export type Permission =
  | 'org:read'
  | 'org:update'
  | 'team:read'
  | 'team:manage'
  | 'pickup:read'
  | 'pickup:manage'
  | 'orders:read'
  | 'orders:write'
  | 'orders:bulk'
  | 'shipments:read'
  | 'shipments:book'
  | 'shipments:cancel'
  | 'shipments:update_status'
  | 'rates:read'
  | 'tracking:read'
  | 'ndr:read'
  | 'ndr:manage'
  | 'returns:read'
  | 'returns:manage'
  | 'wallet:read'
  | 'wallet:recharge'
  | 'wallet:adjust'
  | 'invoices:read'
  | 'audit:read'
  | 'dashboard:read'
  | 'admin:platform';
