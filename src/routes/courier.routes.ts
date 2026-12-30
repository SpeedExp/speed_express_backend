import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate';
import { sendSuccess } from '../common/response';
import { courierAdapter } from '../integrations/courier/mockExpress';
import { getPublicBarcodeAvailability } from '../services/barcode.service';
import { cacheStore } from '../config/redis';

export const courierRouter = Router();

const rateQuerySchema = z.object({
  pickupPincode: z.string().regex(/^\d{6}$/, 'Pickup pincode must be 6 digits'),
  deliveryPincode: z.string().regex(/^\d{6}$/, 'Delivery pincode must be 6 digits'),
  weightGrams: z.coerce.number().min(50).max(100000),
  lengthCm: z.coerce.number().min(1).max(300).default(15),
  breadthCm: z.coerce.number().min(1).max(300).default(12),
  heightCm: z.coerce.number().min(1).max(300).default(10),
  paymentMode: z.enum(['prepaid', 'cod']).default('prepaid'),
  declaredValue: z.coerce.number().min(1).default(500),
});

courierRouter.post('/rates', validate({ body: rateQuerySchema }), async (req, res, next) => {
  try {
    const input = req.body;
    const cacheKey = `rates:${input.pickupPincode}:${input.deliveryPincode}:${input.weightGrams}:${input.lengthCm}x${input.breadthCm}x${input.heightCm}:${input.paymentMode}:${input.declaredValue}`;
    const cached = await cacheStore.getJson<Record<string, unknown>>(cacheKey);
    if (cached) {
      sendSuccess(res, { ...cached, cached: true });
      return;
    }

    const serviceability = await courierAdapter.checkServiceability(
      input.pickupPincode,
      input.deliveryPincode,
    );
    const rates = await courierAdapter.getRates(input);
    const payload = { serviceability, rates, cached: false };
    await cacheStore.setJson(cacheKey, { serviceability, rates }, 120);
    sendSuccess(res, payload);
  } catch (err) {
    next(err);
  }
});

courierRouter.get('/barcode-availability', async (_req, res, next) => {
  try {
    const items = await getPublicBarcodeAvailability();
    sendSuccess(res, { items });
  } catch (err) {
    next(err);
  }
});

courierRouter.get('/serviceability', async (req, res, next) => {
  try {
    const pickupPincode = String(req.query.pickupPincode || '');
    const deliveryPincode = String(req.query.deliveryPincode || '');
    const result = await courierAdapter.checkServiceability(pickupPincode, deliveryPincode);
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
});
