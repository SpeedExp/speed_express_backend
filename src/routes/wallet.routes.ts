import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { sendSuccess } from '../common/response';
import {
  getWalletSummary,
  listInvoices,
  listWalletTransactions,
  rechargeWallet,
} from '../services/wallet.service';
import { NdrCase } from '../models/NdrCase';
import { ReturnRequest } from '../models/ReturnRequest';
import { Errors } from '../common/errors';
import { transitionShipmentStatus } from '../services/shipment.service';

export const walletRouter = Router();
walletRouter.use(requireAuth);

walletRouter.get('/summary', requirePermission('wallet:read'), async (req, res, next) => {
  try {
    const summary = await getWalletSummary(req.auth!.organizationId);
    sendSuccess(res, summary);
  } catch (err) {
    next(err);
  }
});

walletRouter.get('/transactions', requirePermission('wallet:read'), async (req, res, next) => {
  try {
    const result = await listWalletTransactions(
      req.auth!.organizationId,
      req.query as Record<string, unknown>,
    );
    sendSuccess(res, result.items, 200, result.meta);
  } catch (err) {
    next(err);
  }
});

const rechargeSchema = z.object({
  amount: z.coerce.number().min(100, 'Minimum recharge is ₹100').max(500000),
  paymentMethod: z.enum(['upi', 'card', 'netbanking']).default('upi'),
  idempotencyKey: z.string().min(6).max(120).optional(),
});

walletRouter.post('/recharge', requirePermission('wallet:recharge'), validate({ body: rechargeSchema }), async (req, res, next) => {
  try {
    const key =
      req.body.idempotencyKey ||
      req.header('idempotency-key') ||
      `recharge:${req.auth!.organizationId}:${Date.now()}`;
    const result = await rechargeWallet(
      req.auth!,
      req.body.amount,
      req.body.paymentMethod,
      key,
      req,
    );
    sendSuccess(res, result, 201);
  } catch (err) {
    next(err);
  }
});

walletRouter.get('/invoices', requirePermission('invoices:read'), async (req, res, next) => {
  try {
    const items = await listInvoices(req.auth!.organizationId);
    sendSuccess(res, { items });
  } catch (err) {
    next(err);
  }
});

// NDR routes
export const ndrRouter = Router();
ndrRouter.use(requireAuth);

ndrRouter.get('/', requirePermission('ndr:read'), async (req, res, next) => {
  try {
    const items = await NdrCase.find({ organizationId: req.auth!.organizationId })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    sendSuccess(res, { items });
  } catch (err) {
    next(err);
  }
});

const ndrActionSchema = z.object({
  action: z.enum(['reattempt', 'rto']),
  note: z.string().max(300).optional().default(''),
  reattemptDate: z.string().optional(),
});

ndrRouter.post('/:id/action', requirePermission('ndr:manage'), validate({ body: ndrActionSchema }), async (req, res, next) => {
  try {
    const ndr = await NdrCase.findOne({
      _id: req.params.id,
      organizationId: req.auth!.organizationId,
    });
    if (!ndr) throw Errors.notFound('NDR case');

    if (req.body.action === 'reattempt') {
      ndr.status = 'reattempt_requested';
      ndr.actionNote = req.body.note;
      ndr.reattemptDate = req.body.reattemptDate
        ? new Date(req.body.reattemptDate)
        : new Date(Date.now() + 24 * 60 * 60 * 1000);
      await ndr.save();
    } else {
      ndr.status = 'rto_requested';
      ndr.actionNote = req.body.note;
      await ndr.save();
      await transitionShipmentStatus(
        req.auth!.organizationId,
        String(ndr.shipmentId),
        'rto_initiated',
        '',
        req.body.note || 'RTO initiated from NDR desk',
        'manual',
        req.auth,
        req,
      );
    }

    sendSuccess(res, ndr);
  } catch (err) {
    next(err);
  }
});

// Returns routes
export const returnRouter = Router();
returnRouter.use(requireAuth);

returnRouter.get('/', requirePermission('returns:read'), async (req, res, next) => {
  try {
    const items = await ReturnRequest.find({ organizationId: req.auth!.organizationId })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    sendSuccess(res, { items });
  } catch (err) {
    next(err);
  }
});
