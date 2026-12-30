import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission, requireSuperAdmin } from '../middleware/auth';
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
  updateTicketStatusAdmin,
  upsertRateCardAdmin,
} from '../services/admin.service';
import { transitionShipmentStatus } from '../services/shipment.service';
import { Organization } from '../models/Organization';
import { Session } from '../models/Session';
import { User } from '../models/User';
import { Errors } from '../common/errors';
import { recordAudit } from '../services/audit.service';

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
adminRouter.use(requireAuth, requireSuperAdmin);

adminRouter.get('/overview', async (_req, res, next) => {
  try {
    const data = await getEnhancedAdminOverview();
    sendSuccess(res, data);
  } catch (err) {
    next(err);
  }
});

// Orders received across all tenants
adminRouter.get('/orders', async (req, res, next) => {
  try {
    const result = await listAllOrdersAdmin(req.query as Record<string, unknown>);
    sendSuccess(res, result.items, 200, { ...result.meta, summary: result.summary });
  } catch (err) {
    next(err);
  }
});

// Shipments across all tenants + admin status override
adminRouter.get('/shipments', async (req, res, next) => {
  try {
    const result = await listAllShipmentsAdmin(req.query as Record<string, unknown>);
    sendSuccess(res, result.items, 200, result.meta);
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

adminRouter.post('/shipments/:id/status', validate({ body: adminShipStatusSchema }), async (req, res, next) => {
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
adminRouter.get('/users', async (req, res, next) => {
  try {
    const result = await listAllUsersAdmin(req.query as Record<string, unknown>);
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/users/:id/status', async (req, res, next) => {
  try {
    const status = String(req.body.status || '');
    if (!['active', 'suspended'].includes(status)) {
      throw Errors.badRequest('Invalid user status');
    }
    const user = await User.findByIdAndUpdate(req.params.id, { $set: { status } }, { new: true }).lean();
    if (!user) throw Errors.notFound('User');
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
      metadata: { targetEmail: user.email },
    });
    sendSuccess(res, user);
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/organizations', async (_req, res, next) => {
  try {
    const result = await listAllOrganizationsAdmin();
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/organizations/:id/status', async (req, res, next) => {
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

adminRouter.patch('/organizations/:id/plan', async (req, res, next) => {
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
adminRouter.get('/transactions', async (req, res, next) => {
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

adminRouter.post('/transactions/adjust', validate({ body: adjustWalletSchema }), async (req, res, next) => {
  try {
    const result = await adjustOrganizationWalletAdmin(req.auth!, req.body, req);
    sendSuccess(res, result, 201);
  } catch (err) {
    next(err);
  }
});

// Dynamic courier rate cards & commission markup
adminRouter.get('/rates', async (_req, res, next) => {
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

adminRouter.put('/rates', validate({ body: rateCardSchema }), async (req, res, next) => {
  try {
    const card = await upsertRateCardAdmin(req.auth!, req.body, req);
    sendSuccess(res, card);
  } catch (err) {
    next(err);
  }
});

// Support tickets
adminRouter.get('/tickets', async (req, res, next) => {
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

adminRouter.post('/tickets', validate({ body: createTicketSchema }), async (req, res, next) => {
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

adminRouter.patch('/tickets/:id', validate({ body: updateTicketSchema }), async (req, res, next) => {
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
adminRouter.get('/audit-logs', async (req, res, next) => {
  try {
    const result = await listAuditLogsAdmin(req.query as Record<string, unknown>);
    sendSuccess(res, result.items, 200, result.meta);
  } catch (err) {
    next(err);
  }
});
