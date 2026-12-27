import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from '../middleware/rateLimit';
import { validate } from '../middleware/validate';
import { sendSuccess } from '../common/response';
import { Errors } from '../common/errors';
import { processCourierWebhook, trackShipmentPublic } from '../services/tracking.service';
import { verifyWebhookSignature } from '../common/crypto';

export const trackingRouter = Router();

const trackLimiter = rateLimit({
  keyPrefix: 'track',
  maxRequests: 40,
  windowSeconds: 60,
});

trackingRouter.get('/:awb', trackLimiter, async (req, res, next) => {
  try {
    const result = await trackShipmentPublic(String(req.params.awb));
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});

export const webhookRouter = Router();

const courierWebhookSchema = z.object({
  eventId: z.string().min(4).max(120),
  awb: z.string().min(5).max(40),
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
  location: z.string().max(120).optional(),
  description: z.string().max(300).optional(),
});

webhookRouter.post('/courier/:provider', validate({ body: courierWebhookSchema }), async (req, res, next) => {
  try {
    const signature = req.header('x-sx-signature') || '';
    const rawBody = JSON.stringify(req.body);
    if (!signature || !verifyWebhookSignature(rawBody, signature)) {
      throw Errors.unauthorized('Invalid webhook signature', 'INVALID_WEBHOOK_SIGNATURE');
    }

    const result = await processCourierWebhook(
      String(req.params.provider),
      req.body.eventId,
      req.body,
    );
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});
