import { Router } from 'express';
import { z } from 'zod';
import {
  requireAdminAccess,
  requireAdminOrSuperAdmin,
  requireAdminPermission,
  requireAnyAdminPermission,
  requireAuth,
  requirePermission,
  requireSuperAdmin,
} from '../middleware/auth';
import { ADMIN_PERMISSIONS, resolveAccountType, sanitizeAdminPermissions } from '../permissions/rbac';
import { validate } from '../middleware/validate';
import { sendSuccess } from '../common/response';
import { getSellerDashboard } from '../services/dashboard.service';
import {
  adjustOrganizationWalletAdmin,
  createTicketAdmin,
  getEnhancedAdminOverview,
  listAllOrdersAdmin,
  listAllOrganizationsAdmin,
  listAllShipmentsAdmin,
  listAllTransactionsAdmin,
  listAllUsersAdmin,
  listAuditLogsAdmin,
  listRateCardsAdmin,
  listTicketsAdmin,
  updateOrderAdmin,
  updateTicketStatusAdmin,
  upsertRateCardAdmin,
} from '../services/admin.service';
import { getShipmentDetailAdmin, transitionShipmentStatus } from '../services/shipment.service';
import { Organization } from '../models/Organization';
import { Session } from '../models/Session';
import { User } from '../models/User';
import { EmailLog } from '../models/EmailLog';
import { env } from '../config/env';
import { Errors } from '../common/errors';
import { recordAudit } from '../services/audit.service';
import { sendAdminTestEmail } from '../services/emailNotification.service';

export const dashboardRouter = Router();
dashboardRouter.use(requireAuth);

dashboardRouter.get('/', requirePermission('dashboard:read'), async (req, res, next) => {
  try {
    const data = await getSellerDashboard(req.auth!.organizationId);
    sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
});

export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdminAccess);

adminRouter.get('/overview', requireAdminPermission('admin:overview'), async (_req, res, next) => {
  try {
    const data = await getEnhancedAdminOverview();
    sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
});

// Orders received across all tenants
adminRouter.get('/orders', requireAdminPermission('admin:orders'), async (req, res, next) => {
  try {
    const result = await listAllOrdersAdmin(req.query as Record<string, unknown>);
    sendSuccess(res, result.items, 200, { ...result.meta, summary: result.summary });
  } catch (err) {
    next(err);
  }
});

const adminUpdateOrderSchema = z.object({
  status: z.enum(['pending', 'ready_to_ship', 'booked', 'cancelled', 'delivered']).optional(),
  paymentMode: z.enum(['prepaid', 'cod']).optional(),
  courierCategory: z.enum(['by_road', 'by_air', 'premium']).optional(),
  shipmentType: z.enum(['document', '1_5_kg', '1_kg']).optional(),
  preferredCourierCode: z.string().max(60).optional(),
  tags: z
    .array(z.string().trim().regex(/^\d{1,24}$/, 'Tag number must contain digits only'))
    .max(8)
    .optional(),
  numberOfBoxes: z.coerce.number().int().min(1).max(50).optional(),
  eWayBillNumber: z
    .string()
    .trim()
    .regex(/^\d{12}$/, 'E-Way Bill must be exactly 12 digits')
    .or(z.literal(''))
    .optional(),
  orderValue: z.coerce.number().min(1).optional(),
  codAmount: z.coerce.number().min(0).optional(),
  customer: z
    .object({
      name: z.string().min(2).max(120),
      phone: z.string().min(10).max(18),
      email: z.string().email().or(z.literal('')).optional(),
      addressLine1: z.string().min(4).max(200),
      addressLine2: z.string().max(200).optional(),
      city: z.string().min(2).max(80),
      state: z.string().min(2).max(80),
      pincode: z.string().regex(/^\d{6}$/, 'Pincode must be 6 digits'),
    })
    .optional(),
  items: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        sku: z.string().max(60).optional(),
        hsnCode: z.string().max(16).optional(),
        quantity: z.coerce.number().int().min(1),
        unitPrice: z.coerce.number().min(0),
        weightGrams: z.coerce.number().min(1).optional(),
      }),
    )
    .min(1)
    .optional(),
  packageDetails: z
    .object({
      weightGrams: z.coerce.number().min(50).max(100000),
      lengthCm: z.coerce.number().min(1).max(300),
      breadthCm: z.coerce.number().min(1).max(300),
      heightCm: z.coerce.number().min(1).max(300),
    })
    .optional(),
  notes: z.string().max(500).optional(),
});

adminRouter.patch('/orders/:id', requireAdminPermission('admin:orders'), validate({ body: adminUpdateOrderSchema }), async (req, res, next) => {
  try {
    const updated = await updateOrderAdmin(req.auth!, String(req.params.id), req.body, req);
    sendSuccess(res, updated);
  } catch (err) {
    next(err);
  }
});

// Shipments across all tenants + admin status override
adminRouter.get('/shipments', requireAdminPermission('admin:shipments'), async (req, res, next) => {
  try {
    const result = await listAllShipmentsAdmin(req.query as Record<string, unknown>);
    sendSuccess(res, result.items, 200, result.meta);
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/shipments/:idOrAwb/detail', requireAnyAdminPermission('admin:shipments', 'admin:orders'), async (req, res, next) => {
  try {
    const detail = await getShipmentDetailAdmin(String(req.params.idOrAwb));
    sendSuccess(res, detail);
  } catch (err) {
    next(err);
  }
});

const adminShipStatusSchema = z.object({
  organizationId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  status: z.enum([
    'pickup_scheduled',
    'picked_up',
    'in_transit',
    'out_for_delivery',
    'delivered',
    'ndr',
    'rto_initiated',
    'rto_delivered',
    'cancelled',
  ]),
  location: z.string().max(120).optional().default(''),
  description: z.string().max(300).optional().default('Updated by Super Admin'),
});

adminRouter.post('/shipments/:id/status', requireAdminPermission('admin:shipments'), validate({ body: adminShipStatusSchema }), async (req, res, next) => {
  try {
    const updated = await transitionShipmentStatus(
      req.body.organizationId,
      String(req.params.id),
      req.body.status,
      req.body.location,
      req.body.description,
      'manual',
      req.auth,
      req,
    );
    sendSuccess(res, updated);
  } catch (err) {
    next(err);
  }
});

// Users & Organizations
adminRouter.get('/users', requireAdminPermission('admin:users'), async (req, res, next) => {
  try {
    const result = await listAllUsersAdmin(req.query as Record<string, unknown>);
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/users/:id/status', requireAdminOrSuperAdmin, async (req, res, next) => {
  try {
    const status = String(req.body.status || '');
    if (!['active', 'suspended'].includes(status)) {
      throw Errors.badRequest('Invalid user status');
    }
    if (String(req.params.id) === req.auth!.userId && status === 'suspended') {
      throw Errors.badRequest('You cannot suspend your own account.', undefined, 'CANNOT_SUSPEND_SELF');
    }
    const target = await User.findById(req.params.id);
    if (!target) throw Errors.notFound('User');
    const targetType = resolveAccountType(target);
    if (
      req.auth!.accountType === 'admin' &&
      (targetType === 'super_admin' || targetType === 'admin')
    ) {
      throw Errors.forbidden(
        'Only a Super Admin can suspend or reactivate Admin / Super Admin accounts.',
        'SUPER_ADMIN_ONLY',
      );
    }
    target.status = status as 'active' | 'suspended';
    await target.save();
    const user = target.toObject();
    if (status === 'suspended') {
      await Session.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
    }
    await recordAudit({
      actorId: req.auth!.userId,
      actorEmail: req.auth!.email,
      action: `admin.user.${status}`,
      resource: 'user',
      resourceId: String(user._id),
      req,
      metadata: { targetEmail: user.email, targetAccountType: targetType },
    });
    sendSuccess(res, user);
  } catch (err) {
    next(err);
  }
});

const adminUserRoleSchema = z.object({
  accountType: z.enum(['super_admin', 'admin', 'employee', 'seller']),
  adminPermissions: z
    .array(z.enum(ADMIN_PERMISSIONS as [string, ...string[]]))
    .optional(),
});

adminRouter.patch(
  '/users/:id/role',
  requireSuperAdmin,
  validate({ body: adminUserRoleSchema }),
  async (req, res, next) => {
    try {
      const targetId = String(req.params.id);
      const { accountType, adminPermissions } = req.body as {
        accountType: 'super_admin' | 'admin' | 'employee' | 'seller';
        adminPermissions?: string[];
      };

      if (targetId === req.auth!.userId && accountType !== 'super_admin') {
        throw Errors.badRequest(
          'You cannot remove Super Admin access from your own account.',
          undefined,
          'CANNOT_DEMOTE_SELF',
        );
      }

      const existing = await User.findById(targetId);
      if (!existing) throw Errors.notFound('User');

      const previousType = resolveAccountType(existing);
      const nextPermissions =
        accountType === 'employee' ? sanitizeAdminPermissions(adminPermissions) : [];

      if (accountType === 'employee' && nextPermissions.length === 0) {
        throw Errors.badRequest(
          'Select at least one permission for an Employee account.',
          undefined,
          'EMPLOYEE_PERMISSIONS_REQUIRED',
        );
      }

      existing.accountType = accountType;
      existing.adminPermissions = nextPermissions;
      existing.isSuperAdmin = accountType === 'super_admin';
      await existing.save();

      await recordAudit({
        actorId: req.auth!.userId,
        actorEmail: req.auth!.email,
        action: 'admin.user.role_change',
        resource: 'user',
        resourceId: String(existing._id),
        outcome: 'success',
        req,
        metadata: {
          targetEmail: existing.email,
          previousType,
          newType: accountType,
          adminPermissions: nextPermissions,
        },
      });

      sendSuccess(res, {
        ...existing.toObject(),
        accountType,
        adminPermissions: nextPermissions,
      });
    } catch (err) {
      next(err);
    }
  },
);

adminRouter.get(
  '/organizations',
  requireAnyAdminPermission('admin:users', 'admin:tickets', 'admin:transactions', 'admin:orders'),
  async (_req, res, next) => {
    try {
      const result = await listAllOrganizationsAdmin();
      sendSuccess(res, result);
    } catch (err) {
      next(err);
    }
  },
);

adminRouter.patch('/organizations/:id/status', requireAdminOrSuperAdmin, async (req, res, next) => {
  try {
    const status = String(req.body.status || '');
    if (!['active', 'suspended', 'pending_kyc'].includes(status)) {
      throw Errors.badRequest('Invalid organization status');
    }
    const org = await Organization.findByIdAndUpdate(
      req.params.id,
      { $set: { status } },
      { new: true },
    ).lean();
    if (!org) throw Errors.notFound('Organization');
    await recordAudit({
      actorId: req.auth!.userId,
      actorEmail: req.auth!.email,
      organizationId: String(org._id),
      action: `admin.org.${status}`,
      resource: 'organization',
      resourceId: String(org._id),
      req,
    });
    sendSuccess(res, org);
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/organizations/:id/plan', requireAdminOrSuperAdmin, async (req, res, next) => {
  try {
    const plan = String(req.body.plan || '');
    if (!['starter', 'growth', 'enterprise'].includes(plan)) {
      throw Errors.badRequest('Invalid plan');
    }
    const org = await Organization.findByIdAndUpdate(
      req.params.id,
      { $set: { plan } },
      { new: true },
    ).lean();
    if (!org) throw Errors.notFound('Organization');
    await recordAudit({
      actorId: req.auth!.userId,
      actorEmail: req.auth!.email,
      organizationId: String(org._id),
      action: 'admin.org.plan_update',
      resource: 'organization',
      resourceId: String(org._id),
      req,
      metadata: { plan },
    });
    sendSuccess(res, org);
  } catch (err) {
    next(err);
  }
});

// Per-user / per-org transaction logs + manual adjustment
adminRouter.get('/transactions', requireAdminPermission('admin:transactions'), async (req, res, next) => {
  try {
    const result = await listAllTransactionsAdmin(req.query as Record<string, unknown>);
    sendSuccess(res, result.items, 200, { ...result.meta, summary: result.summary });
  } catch (err) {
    next(err);
  }
});

const adjustWalletSchema = z.object({
  organizationId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  type: z.enum(['credit', 'debit']),
  amount: z.coerce.number().min(1).max(1000000),
  reason: z.string().min(4, 'Reason must be at least 4 characters').max(250),
});

adminRouter.post('/transactions/adjust', requireAdminPermission('admin:wallet_adjust'), validate({ body: adjustWalletSchema }), async (req, res, next) => {
  try {
    const result = await adjustOrganizationWalletAdmin(req.auth!, req.body, req);
    sendSuccess(res, result, 201);
  } catch (err) {
    next(err);
  }
});

// Dynamic courier rate cards & commission markup
adminRouter.get('/rates', requireAnyAdminPermission('admin:rates', 'admin:barcodes'), async (_req, res, next) => {
  try {
    const items = await listRateCardsAdmin();
    sendSuccess(res, { items });
  } catch (err) {
    next(err);
  }
});

const rateCardSchema = z.object({
  courierCode: z.string().min(2).max(60),
  courierName: z.string().min(2).max(80),
  serviceName: z.string().min(2).max(100),
  mode: z.enum(['air', 'surface']),
  courierCategory: z.enum(['by_road', 'by_air', 'premium']).optional().default('by_road'),
  availableShipmentTypes: z
    .array(z.enum(['document', '1_5_kg', '1_kg']))
    .min(1, 'Select at least one shipment type')
    .optional()
    .default(['document', '1_5_kg', '1_kg']),
  useBarcodeInventory: z.boolean().optional().default(true),
  awbPrefix: z.string().min(2).max(6),
  base500g: z.coerce.number().min(1).max(5000),
  extra500g: z.coerce.number().min(0).max(5000),
  codPercent: z.coerce.number().min(0).max(0.25),
  codMin: z.coerce.number().min(0).max(500),
  platformMarkupPercent: z.coerce.number().min(0).max(100),
  speedBonusDays: z.coerce.number().int().min(-3).max(10).default(0),
  rating: z.coerce.number().min(1).max(5).default(4.5),
  features: z.array(z.string()).optional().default([]),
  isActive: z.boolean().default(true),
});

adminRouter.put('/rates', requireAdminPermission('admin:rates'), validate({ body: rateCardSchema }), async (req, res, next) => {
  try {
    const card = await upsertRateCardAdmin(req.auth!, req.body, req);
    sendSuccess(res, card);
  } catch (err) {
    next(err);
  }
});

// Support tickets
adminRouter.get('/tickets', requireAdminPermission('admin:tickets'), async (req, res, next) => {
  try {
    const items = await listTicketsAdmin(req.query as Record<string, unknown>);
    sendSuccess(res, { items });
  } catch (err) {
    next(err);
  }
});

const createTicketSchema = z.object({
  organizationId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  subject: z.string().min(4).max(160),
  category: z.enum(['delivery_delay', 'ndr_issue', 'billing', 'cod_payout', 'technical', 'other']),
  priority: z.enum(['low', 'medium', 'high', 'urgent']),
  awb: z.string().max(40).optional(),
  description: z.string().min(6).max(1000),
});

adminRouter.post('/tickets', requireAdminPermission('admin:tickets'), validate({ body: createTicketSchema }), async (req, res, next) => {
  try {
    const ticket = await createTicketAdmin(req.auth!, req.body);
    sendSuccess(res, ticket, 201);
  } catch (err) {
    next(err);
  }
});

const updateTicketSchema = z.object({
  status: z.enum(['open', 'in_progress', 'resolved', 'closed']),
  resolutionNote: z.string().max(600).optional().default(''),
});

adminRouter.patch('/tickets/:id', requireAdminPermission('admin:tickets'), validate({ body: updateTicketSchema }), async (req, res, next) => {
  try {
    const ticket = await updateTicketStatusAdmin(
      req.auth!,
      String(req.params.id),
      req.body.status,
      req.body.resolutionNote,
      req,
    );
    sendSuccess(res, ticket);
  } catch (err) {
    next(err);
  }
});

// Platform Audit Logs
adminRouter.get('/audit-logs', requireAdminPermission('admin:audit'), async (req, res, next) => {
  try {
    const result = await listAuditLogsAdmin(req.query as Record<string, unknown>);
    sendSuccess(res, result.items, 200, result.meta);
  } catch (err) {
    next(err);
  }
});

// Transactional Email Logs & Live Provider Test
adminRouter.get(
  '/emails',
  requireAnyAdminPermission('admin:audit', 'admin:overview'),
  async (req, res, next) => {
    try {
      const limit = Math.min(100, Math.max(10, Number(req.query.limit) || 40));
      const filter: Record<string, unknown> = {};
      if (typeof req.query.status === 'string' && ['sent', 'failed'].includes(req.query.status)) {
        filter.status = req.query.status;
      }
      if (typeof req.query.template === 'string' && req.query.template) {
        filter.template = req.query.template;
      }
      const items = await EmailLog.find(filter)
        .populate('organizationId', 'name')
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean();

      sendSuccess(res, {
        provider: env.EMAIL_PROVIDER,
        from: env.EMAIL_FROM,
        configured:
          env.EMAIL_PROVIDER === 'console' ||
          (env.EMAIL_PROVIDER === 'resend' && Boolean(env.EMAIL_PROVIDER_API_KEY)) ||
          (env.EMAIL_PROVIDER === 'smtp' &&
            Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS)),
        items,
      });
    } catch (err) {
      next(err);
    }
  },
);

adminRouter.post(
  '/emails/test',
  requireAdminOrSuperAdmin,
  validate({ body: z.object({ to: z.string().email('Enter a valid email address') }) }),
  async (req, res, next) => {
    try {
      const result = await sendAdminTestEmail(req.body.to, req.auth!.organizationId);
      sendSuccess(res, result, result.status === 'sent' ? 200 : 502);
    } catch (err) {
      next(err);
    }
  },
);
