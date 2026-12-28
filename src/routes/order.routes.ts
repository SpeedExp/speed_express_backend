import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { sendSuccess } from '../common/response';
import {
  bulkCreateOrders,
  cancelOrder,
  createOrder,
  getOrderById,
  listOrders,
} from '../services/order.service';

export const orderRouter = Router();
orderRouter.use(requireAuth);

const createOrderSchema = z.object({
  externalOrderId: z.string().max(80).optional(),
  paymentMode: z.enum(['prepaid', 'cod']),
  orderValue: z.coerce.number().min(1),
  codAmount: z.coerce.number().min(0).optional(),
  customer: z.object({
    name: z.string().min(2).max(120),
    phone: z.string().min(10).max(18),
    email: z.string().email().or(z.literal('')).optional(),
    addressLine1: z.string().min(4).max(200),
    addressLine2: z.string().max(200).optional(),
    city: z.string().min(2).max(80),
    state: z.string().min(2).max(80),
    pincode: z.string().regex(/^\d{6}$/, 'Pincode must be 6 digits'),
  }),
  pickupAddressId: z.string().regex(/^[0-9a-fA-F]{24}$/).optional(),
  items: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        sku: z.string().max(60).optional(),
        quantity: z.coerce.number().int().min(1),
        unitPrice: z.coerce.number().min(0),
        weightGrams: z.coerce.number().min(1).optional(),
      }),
    )
    .min(1),
  weightGrams: z.coerce.number().min(50).max(100000),
  lengthCm: z.coerce.number().min(1).max(300),
  breadthCm: z.coerce.number().min(1).max(300),
  heightCm: z.coerce.number().min(1).max(300),
  notes: z.string().max(500).optional(),
});

orderRouter.get('/', requirePermission('orders:read'), async (req, res, next) => {
  try {
    const result = await listOrders(req.auth!.organizationId, req.query as Record<string, unknown>);
    sendSuccess(res, result.items, 200, result.meta);
  } catch (err) {
    next(err);
  }
});

orderRouter.get('/:id', requirePermission('orders:read'), async (req, res, next) => {
  try {
    const order = await getOrderById(req.auth!.organizationId, String(req.params.id));
    sendSuccess(res, order);
  } catch (err) {
    next(err);
  }
});

orderRouter.post('/', requirePermission('orders:write'), validate({ body: createOrderSchema }), async (req, res, next) => {
  try {
    const order = await createOrder(req.auth!, req.body, req);
    sendSuccess(res, order, 201);
  } catch (err) {
    next(err);
  }
});

orderRouter.post(
  '/bulk',
  requirePermission('orders:bulk'),
  validate({ body: z.object({ orders: z.array(createOrderSchema).min(1).max(50) }) }),
  async (req, res, next) => {
    try {
      const result = await bulkCreateOrders(req.auth!, req.body.orders, req);
      sendSuccess(res, result, 201);
    } catch (err) {
      next(err);
    }
  },
);

orderRouter.post('/:id/cancel', requirePermission('orders:write'), async (req, res, next) => {
  try {
    const order = await cancelOrder(req.auth!, String(req.params.id), req);
    sendSuccess(res, order);
  } catch (err) {
    next(err);
  }
});
