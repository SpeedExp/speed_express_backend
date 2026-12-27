import { Errors } from '../common/errors';
import { Shipment } from '../models/Shipment';
import { TrackingEvent } from '../models/TrackingEvent';
import { WebhookEvent } from '../models/WebhookEvent';
import { transitionShipmentStatus } from './shipment.service';
import type { ShipmentStatus } from '../models/Shipment';

/**
 * Public AWB tracking lookup — strips private seller/phone details to protect PII.
 */
export async function trackShipmentPublic(awbRaw: string) {
  const awb = awbRaw.trim().toUpperCase();
  if (!awb || awb.length < 5) {
    throw Errors.badRequest('Please enter a valid AWB tracking number.');
  }

  const shipment = await Shipment.findOne({ awb }).lean();
  if (!shipment) {
    throw Errors.notFound('No shipment found for this AWB number');
  }

  const events = await TrackingEvent.find({ shipmentId: shipment._id })
    .sort({ eventTime: -1 })
    .select('status title description location eventTime')
    .lean();

  return {
    awb: shipment.awb,
    orderNumber: shipment.orderNumber,
    courierName: shipment.courierName,
    serviceName: shipment.serviceName,
    status: shipment.status,
    paymentMode: shipment.paymentMode,
    currentLocation: shipment.currentLocation,
    origin: {
      city: shipment.pickupSnapshot.city,
      state: shipment.pickupSnapshot.state,
    },
    destination: {
      city: shipment.deliverySnapshot.city,
      state: shipment.deliverySnapshot.state,
      pincode: shipment.deliverySnapshot.pincode,
    },
    estimatedDeliveryDate: shipment.estimatedDeliveryDate,
    deliveredAt: shipment.deliveredAt,
    updatedAt: shipment.updatedAt,
    events,
  };
}

/**
 * Deduplicated inbound courier webhook ingestion.
 */
export async function processCourierWebhook(
  provider: string,
  eventId: string,
  payload: { awb: string; status: ShipmentStatus; location?: string; description?: string },
) {
  const existing = await WebhookEvent.findOne({ provider, eventId }).lean();
  if (existing && existing.status === 'processed') {
    return { deduplicated: true, webhookId: String(existing._id) };
  }

  const webhook = await WebhookEvent.findOneAndUpdate(
    { provider, eventId },
    {
      $setOnInsert: {
        provider,
        eventId,
        awb: payload.awb.toUpperCase(),
        payload,
        status: 'received',
      },
    },
    { upsert: true, new: true },
  );

  try {
    const shipment = await Shipment.findOne({ awb: payload.awb.toUpperCase() }).lean();
    if (!shipment) {
      throw Errors.notFound(`Shipment with AWB ${payload.awb}`);
    }

    await transitionShipmentStatus(
      String(shipment.organizationId),
      String(shipment._id),
      payload.status,
      payload.location || '',
      payload.description || `Updated via ${provider} webhook`,
      'courier_webhook',
    );

    webhook.status = 'processed';
    webhook.processedAt = new Date();
    await webhook.save();

    return { deduplicated: false, webhookId: String(webhook._id) };
  } catch (err) {
    webhook.status = 'failed';
    webhook.errorMessage = err instanceof Error ? err.message : 'Webhook processing failed';
    await webhook.save();
    throw err;
  }
}
