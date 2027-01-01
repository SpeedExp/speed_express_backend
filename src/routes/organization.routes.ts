import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { sendSuccess } from '../common/response';
import { Errors } from '../common/errors';
import { hashPassword, generateOpaqueToken } from '../common/crypto';
import { normalizeEmail, normalizePhone } from '../common/normalize';
import { Organization } from '../models/Organization';
import { Membership } from '../models/Membership';
import { User } from '../models/User';
import { PickupAddress } from '../models/PickupAddress';
import { AuditLog } from '../models/AuditLog';
import { recordAudit } from '../services/audit.service';

export const orgRouter = Router();

orgRouter.use(requireAuth);

orgRouter.get('/', async (req, res, next) => {
  try {
    const memberships = await Membership.find({ userId: req.auth!.userId, status: 'active' })
      .populate('organizationId', 'name slug plan status walletBalance')
      .lean();
    sendSuccess(res, { items: memberships });
  } catch (err) {
    next(err);
  }
});

orgRouter.get('/current', requirePermission('org:read'), async (req, res, next) => {
  try {
    const org = await Organization.findById(req.auth!.organizationId).lean();
    if (!org) throw Errors.notFound('Organization');
    sendSuccess(res, org);
  } catch (err) {
    next(err);
  }
});

const updateOrgSchema = z.object({
  name: z.string().min(2).max(140).optional(),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GSTIN')
    .or(z.literal(''))
    .optional(),
  pan: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'Enter a valid 10-character PAN')
    .or(z.literal(''))
    .optional(),
  website: z.string().url('Enter a valid URL starting with https://').or(z.literal('')).optional(),
  supportEmail: z.string().email('Enter a valid support email').or(z.literal('')).optional(),
  supportPhone: z.string().max(20).optional(),
  billing: z
    .object({
      legalName: z.string().max(160).optional(),
      addressLine1: z.string().max(240).optional(),
      city: z.string().max(80).optional(),
      state: z.string().max(80).optional(),
      pincode: z.string().regex(/^\d{6}$/, 'Billing pincode must be 6 digits').or(z.literal('')).optional(),
      email: z.string().email('Enter a valid billing email').or(z.literal('')).optional(),
      phone: z.string().max(20).optional(),
    })
    .optional(),
  webhookUrl: z.string().url().or(z.literal('')).optional(),
  settings: z
    .object({
      defaultCourier: z.string().optional(),
      autoSelectCheapest: z.boolean().optional(),
      codEnabled: z.boolean().optional(),
      notificationsEnabled: z.boolean().optional(),
    })
    .optional(),
});

orgRouter.patch('/current', requirePermission('org:update'), validate({ body: updateOrgSchema }), async (req, res, next) => {
  try {
    const org = await Organization.findByIdAndUpdate(
      req.auth!.organizationId,
      { $set: req.body },
      { new: true, runValidators: true },
    ).lean();
    if (!org) throw Errors.notFound('Organization');

    await recordAudit({
      actorId: req.auth!.userId,
      actorEmail: req.auth!.email,
      organizationId: req.auth!.organizationId,
      action: 'organization.update',
      resource: 'organization',
      resourceId: String(org._id),
      req,
    });
    sendSuccess(res, org);
  } catch (err) {
    next(err);
  }
});

// Team members
orgRouter.get('/team', requirePermission('team:read'), async (req, res, next) => {
  try {
    const members = await Membership.find({ organizationId: req.auth!.organizationId })
      .populate('userId', 'name email phone status lastLoginAt')
      .sort({ createdAt: 1 })
      .lean();
    sendSuccess(res, { items: members });
  } catch (err) {
    next(err);
  }
});

const inviteMemberSchema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email(),
  phone: z.string().min(10).max(18),
  role: z.enum(['admin', 'manager', 'operations', 'finance', 'support']),
});

orgRouter.post('/team', requirePermission('team:manage'), validate({ body: inviteMemberSchema }), async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body.email);
    const phone = normalizePhone(req.body.phone);
    let user = await User.findOne({ email });
    let tempPassword: string | undefined;

    if (!user) {
      tempPassword = `SX${generateOpaqueToken(6)}9`;
      user = await User.create({
        name: req.body.name.trim(),
        email,
        phone,
        passwordHash: await hashPassword(tempPassword),
        status: 'active',
        accountType: 'seller',
        adminPermissions: [],
        isSuperAdmin: false,
      });
    }

    const existing = await Membership.findOne({
      userId: user._id,
      organizationId: req.auth!.organizationId,
    });
    if (existing) {
      throw Errors.conflict('This user is already a member of your workspace.');
    }

    const membership = await Membership.create({
      userId: user._id,
      organizationId: req.auth!.organizationId,
      role: req.body.role,
      status: 'active',
      invitedBy: req.auth!.userId,
    });

    await recordAudit({
      actorId: req.auth!.userId,
      actorEmail: req.auth!.email,
      organizationId: req.auth!.organizationId,
      action: 'team.invite',
      resource: 'membership',
      resourceId: String(membership._id),
      req,
      metadata: { invitedEmail: email, role: req.body.role },
    });

    sendSuccess(
      res,
      {
        membership,
        user: { id: user._id, name: user.name, email: user.email, phone: user.phone },
        ...(tempPassword ? { tempPasswordHint: tempPassword } : {}),
      },
      201,
    );
  } catch (err) {
    next(err);
  }
});

// Pickup addresses / warehouses
orgRouter.get('/pickup-addresses', requirePermission('pickup:read'), async (req, res, next) => {
  try {
    const items = await PickupAddress.find({
      organizationId: req.auth!.organizationId,
      isActive: true,
    })
      .sort({ isDefault: -1, createdAt: -1 })
      .lean();
    sendSuccess(res, { items });
  } catch (err) {
    next(err);
  }
});

const pickupSchema = z.object({
  label: z.string().min(2).max(80),
  contactName: z.string().min(2).max(100),
  phone: z.string().min(10).max(18),
  email: z.string().email().or(z.literal('')).optional(),
  addressLine1: z.string().min(5).max(200),
  addressLine2: z.string().max(200).optional(),
  city: z.string().min(2).max(80),
  state: z.string().min(2).max(80),
  pincode: z.string().regex(/^\d{6}$/, 'Pincode must be 6 digits'),
  isDefault: z.boolean().optional(),
});

orgRouter.post('/pickup-addresses', requirePermission('pickup:manage'), validate({ body: pickupSchema }), async (req, res, next) => {
  try {
    if (req.body.isDefault) {
      await PickupAddress.updateMany(
        { organizationId: req.auth!.organizationId },
        { $set: { isDefault: false } },
      );
    }
    const existingCount = await PickupAddress.countDocuments({
      organizationId: req.auth!.organizationId,
      isActive: true,
    });
    const addr = await PickupAddress.create({
      ...req.body,
      phone: normalizePhone(req.body.phone),
      organizationId: req.auth!.organizationId,
      isDefault: req.body.isDefault ?? existingCount === 0,
    });
    sendSuccess(res, addr, 201);
  } catch (err) {
    next(err);
  }
});

orgRouter.delete('/pickup-addresses/:id', requirePermission('pickup:manage'), async (req, res, next) => {
  try {
    const addr = await PickupAddress.findOneAndUpdate(
      { _id: req.params.id, organizationId: req.auth!.organizationId },
      { $set: { isActive: false } },
      { new: true },
    );
    if (!addr) throw Errors.notFound('Pickup address');
    sendSuccess(res, { deleted: true });
  } catch (err) {
    next(err);
  }
});

// Organization audit logs
orgRouter.get('/audit-logs', requirePermission('audit:read'), async (req, res, next) => {
  try {
    const items = await AuditLog.find({ organizationId: req.auth!.organizationId })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    sendSuccess(res, { items });
  } catch (err) {
    next(err);
  }
});
