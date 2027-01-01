import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { sendSuccess } from '../common/response';
import {
  bookShipmentForOrder,
  getShipmentDetail,
  listShipments,
  transitionShipmentStatus,
} from '../services/shipment.service';

export const shipmentRouter = Router();
shipmentRouter.use(requireAuth);

const bookSchema = z.object({
  orderId: z.string().regex(/^[0-9a-fA-F]{24}$/),
  pickupAddressId: z.string().regex(/^[0-9a-fA-F]{24}$/).optional(),
  courierCode: z.string().min(2).max(60).optional(),
  courierCategory: z.enum(['by_road', 'by_air', 'premium']).optional(),
  shipmentType: z.enum(['document', '1_5_kg', '1_kg']).optional(),
});

const statusSchema = z.object({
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
  description: z.string().max(300).optional().default(''),
});

shipmentRouter.get('/', requirePermission('shipments:read'), async (req, res, next) => {
  try {
    const result = await listShipments(req.auth!.organizationId, req.query as Record<string, unknown>);
    sendSuccess(res, result.items, 200, result.meta);
  } catch (err) {
    next(err);
  }
});

shipmentRouter.get('/:idOrAwb', requirePermission('shipments:read'), async (req, res, next) => {
  try {
    const detail = await getShipmentDetail(req.auth!.organizationId, String(req.params.idOrAwb));
    sendSuccess(res, detail);
  } catch (err) {
    next(err);
  }
});

shipmentRouter.post('/book', requirePermission('shipments:book'), validate({ body: bookSchema }), async (req, res, next) => {
  try {
    const shipment = await bookShipmentForOrder(
      req.auth!,
      req.body.orderId,
      req.body.courierCode,
      req,
      {
        pickupAddressId: req.body.pickupAddressId,
        courierCategory: req.body.courierCategory,
        shipmentType: req.body.shipmentType,
      },
    );
    sendSuccess(res, shipment, 201);
  } catch (err) {
    next(err);
  }
});

shipmentRouter.post(
  '/:id/status',
  requirePermission('shipments:update_status'),
  validate({ body: statusSchema }),
  async (req, res, next) => {
    try {
      const shipment = await transitionShipmentStatus(
        req.auth!.organizationId,
        String(req.params.id),
        req.body.status,
        req.body.location,
        req.body.description,
        'manual',
        req.auth,
        req,
      );
      sendSuccess(res, shipment);
    } catch (err) {
      next(err);
    }
  },
);

shipmentRouter.post('/:id/cancel', requirePermission('shipments:cancel'), async (req, res, next) => {
  try {
    const shipment = await transitionShipmentStatus(
      req.auth!.organizationId,
      String(req.params.id),
      'cancelled',
      '',
      'Cancelled by seller',
      'manual',
      req.auth,
      req,
    );
    sendSuccess(res, shipment);
  } catch (err) {
    next(err);
  }
});
