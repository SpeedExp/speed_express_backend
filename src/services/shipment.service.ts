import type { Request } from 'express';
import { cacheStore } from '../config/redis';
import { Errors } from '../common/errors';
import { parsePagination } from '../common/normalize';
import type { AuthContext } from '../common/types';
import { courierAdapter } from '../integrations/courier/mockExpress';
import { Order } from '../models/Order';
import { PickupAddress } from '../models/PickupAddress';
import { Shipment, type ShipmentStatus } from '../models/Shipment';
import { TrackingEvent } from '../models/TrackingEvent';
import { NdrCase } from '../models/NdrCase';
import {
  CATEGORY_LABELS,
  SHIPMENT_TYPE_LABELS,
  type CourierCategory,
  type ICourierBarcode,
  type ShipmentType,
} from '../models/CourierBarcode';
import {
  assignNextBarcodeAtomically,
  linkBarcodeToShipment,
  releaseClaimedBarcode,
} from './barcode.service';
import { postWalletLedger } from './wallet.service';
import { recordAudit } from './audit.service';
import { enqueueNotification } from '../queues/queues';

/**
 * Enforced Shipment State Machine (prevents illegal lifecycle jumps)
 */
const ALLOWED_TRANSITIONS: Record<ShipmentStatus, ShipmentStatus[]> = {
  pending: ['ready_to_ship', 'booked', 'cancelled'],
  ready_to_ship: ['booked', 'cancelled'],
  booked: ['pickup_scheduled', 'picked_up', 'cancelled'],
  pickup_scheduled: ['picked_up', 'cancelled'],
  picked_up: ['in_transit', 'ndr'],
  in_transit: ['out_for_delivery', 'ndr', 'rto_initiated'],
  out_for_delivery: ['delivered', 'ndr'],
  ndr: ['out_for_delivery', 'delivered', 'rto_initiated'],
  rto_initiated: ['rto_delivered'],
  rto_delivered: [],
  delivered: [],
  cancelled: [],
};

export function canTransition(from: ShipmentStatus, to: ShipmentStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

const STATUS_TITLES: Record<ShipmentStatus, string> = {
  pending: 'Order Created',
  ready_to_ship: 'Ready to Ship',
  booked: 'AWB Generated & Shipment Booked',
  pickup_scheduled: 'Pickup Scheduled',
  picked_up: 'Picked Up from Warehouse',
  in_transit: 'In Transit',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered Successfully',
  ndr: 'Delivery Attempt Failed (NDR)',
  rto_initiated: 'Return to Origin (RTO) Initiated',
  rto_delivered: 'Returned to Origin (RTO Delivered)',
  cancelled: 'Shipment Cancelled',
};

export async function bookShipmentForOrder(
  auth: AuthContext,
  orderId: string,
  courierCode: string,
  req?: Request,
  options?: {
    courierCategory?: CourierCategory;
    shipmentType?: ShipmentType;
  },
) {
  const order = await Order.findOne({ _id: orderId, organizationId: auth.organizationId });
  if (!order) throw Errors.notFound('Order');
  if (order.status === 'booked' && order.shipmentId) {
    throw Errors.conflict('This order already has an active shipment booked.');
  }
  if (order.status === 'cancelled') {
    throw Errors.badRequest('Cannot book a cancelled order.');
  }

  let pickup = order.pickupAddressId
    ? await PickupAddress.findOne({ _id: order.pickupAddressId, organizationId: auth.organizationId }).lean()
    : null;
  if (!pickup) {
    pickup = await PickupAddress.findOne({
      organizationId: auth.organizationId,
      isActive: true,
    })
      .sort({ isDefault: -1, createdAt: 1 })
      .lean();
  }
  if (!pickup) {
    throw Errors.badRequest('Please add a pickup warehouse address before booking shipments.');
  }

  const rates = await courierAdapter.getRates({
    pickupPincode: pickup.pincode,
    deliveryPincode: order.customer.pincode,
    weightGrams: order.packageDetails.weightGrams,
    lengthCm: order.packageDetails.lengthCm,
    breadthCm: order.packageDetails.breadthCm,
    heightCm: order.packageDetails.heightCm,
    paymentMode: order.paymentMode,
    declaredValue: order.orderValue,
  });

  const selectedRate = rates.find((r) => r.courierCode === courierCode) ?? rates[0];
  if (!selectedRate || !selectedRate.serviceable) {
    throw Errors.badRequest('Selected courier is not serviceable for this route.');
  }

  // Strictly resolve Courier Category & Shipment Type (never fall back across categories!)
  const resolvedCategory: CourierCategory =
    options?.courierCategory ?? selectedRate.courierCategory;

  if (options?.courierCategory && options.courierCategory !== selectedRate.courierCategory) {
    throw Errors.badRequest(
      `Selected courier "${selectedRate.serviceName}" belongs to ${CATEGORY_LABELS[selectedRate.courierCategory]}, not ${CATEGORY_LABELS[options.courierCategory]}.`,
      undefined,
      'CATEGORY_MISMATCH',
    );
  }

  const inferredType: ShipmentType =
    order.packageDetails.chargedWeightGrams <= 500
      ? 'document'
      : order.packageDetails.chargedWeightGrams <= 1000
        ? '1_kg'
        : '1_5_kg';
  const resolvedShipmentType: ShipmentType = options?.shipmentType ?? inferredType;

  if (
    selectedRate.availableShipmentTypes.length > 0 &&
    !selectedRate.availableShipmentTypes.includes(resolvedShipmentType)
  ) {
    throw Errors.badRequest(
      `${selectedRate.serviceName} does not support shipment type "${SHIPMENT_TYPE_LABELS[resolvedShipmentType]}".`,
      undefined,
      'SHIPMENT_TYPE_NOT_SUPPORTED',
    );
  }

  // Atomically claim barcode BEFORE debiting wallet so out-of-stock never charges the user!
  let claimedBarcode: ICourierBarcode | null = null;
  if (selectedRate.useBarcodeInventory) {
    claimedBarcode = await assignNextBarcodeAtomically({
      courierCategory: resolvedCategory,
      shipmentType: resolvedShipmentType,
      courierCode: selectedRate.courierCode,
      organizationId: auth.organizationId,
      orderId: String(order._id),
      orderNumber: order.orderNumber,
      userId: auth.userId,
    });
  }

  let shipment;
  try {
    // Debit wallet atomically with idempotency key tied to order + booking
    const ledgerKey = `ship-debit:${order._id}:${selectedRate.courierCode}`;
    await postWalletLedger({
      organizationId: auth.organizationId,
      type: 'debit',
      category: 'shipment_charge',
      amount: selectedRate.totalCharge,
      idempotencyKey: ledgerKey,
      referenceType: 'order',
      referenceId: order.orderNumber,
      description: `Shipping charge for ${order.orderNumber} (${selectedRate.serviceName})`,
      createdBy: auth.userId,
      metadata: {
        courierCode: selectedRate.courierCode,
        courierCategory: resolvedCategory,
        shipmentType: resolvedShipmentType,
      },
    });

    const booking = await courierAdapter.bookShipment({
      orderNumber: order.orderNumber,
      courierCode: selectedRate.courierCode,
      paymentMode: order.paymentMode,
      codAmount: order.codAmount,
      pickup: {
        contactName: pickup.contactName,
        phone: pickup.phone,
        addressLine1: pickup.addressLine1,
        city: pickup.city,
        state: pickup.state,
        pincode: pickup.pincode,
      },
      delivery: {
        name: order.customer.name,
        phone: order.customer.phone,
        addressLine1: order.customer.addressLine1,
        city: order.customer.city,
        state: order.customer.state,
        pincode: order.customer.pincode,
      },
      chargedWeightGrams: selectedRate.chargedWeightGrams,
    });

    const assignedAwb = claimedBarcode ? claimedBarcode.barcode : booking.awb;

    shipment = await Shipment.create({
      organizationId: auth.organizationId,
      orderId: order._id,
      orderNumber: order.orderNumber,
      awb: assignedAwb,
      courierCode: selectedRate.courierCode,
      courierName: selectedRate.courierName,
      serviceName: selectedRate.serviceName,
      courierCategory: resolvedCategory,
      shipmentType: resolvedShipmentType,
      barcodeId: claimedBarcode ? claimedBarcode._id : null,
      barcodeSource: claimedBarcode ? 'inventory' : 'generated',
      status: 'booked',
      paymentMode: order.paymentMode,
      codAmount: order.codAmount,
      shippingCharge: selectedRate.baseCharge,
      codCharge: selectedRate.codCharge,
      gstAmount: selectedRate.gstAmount,
      totalCharge: selectedRate.totalCharge,
      chargedWeightGrams: selectedRate.chargedWeightGrams,
      estimatedDeliveryDate: new Date(selectedRate.estimatedDeliveryDate),
      pickupScheduledAt: booking.pickupScheduledAt,
      pickupSnapshot: {
        label: pickup.label,
        contactName: pickup.contactName,
        phone: pickup.phone,
        addressLine1: pickup.addressLine1,
        city: pickup.city,
        state: pickup.state,
        pincode: pickup.pincode,
      },
      deliverySnapshot: {
        name: order.customer.name,
        phone: order.customer.phone,
        addressLine1: order.customer.addressLine1,
        addressLine2: order.customer.addressLine2,
        city: order.customer.city,
        state: order.customer.state,
        pincode: order.customer.pincode,
      },
      currentLocation: `${pickup.city}, ${pickup.state}`,
      labelUrl: `/dashboard/shipments/${assignedAwb}/label`,
      providerReference: booking.providerReference,
      createdBy: auth.userId,
    });

    if (claimedBarcode) {
      await linkBarcodeToShipment(claimedBarcode._id, shipment._id);
    }
  } catch (err) {
    // Safety rollback: release barcode if debit or shipment creation failed
    if (claimedBarcode) {
      await releaseClaimedBarcode(claimedBarcode._id).catch(() => {});
    }
    throw err;
  }

  order.status = 'booked';
  order.shipmentId = shipment._id;
  await order.save();

  await TrackingEvent.create({
    organizationId: auth.organizationId,
    shipmentId: shipment._id,
    awb: shipment.awb,
    status: 'booked',
    title: STATUS_TITLES.booked,
    description: `Assigned to ${selectedRate.serviceName}. Pickup scheduled from ${pickup.city}.`,
    location: `${pickup.city}, ${pickup.state}`,
    source: 'system',
    eventTime: new Date(),
  });

  await enqueueNotification({
    type: 'shipment_booked',
    to: auth.email,
    subject: `Shipment booked: ${shipment.awb}`,
    body: `Order ${order.orderNumber} booked via ${selectedRate.serviceName}.`,
  });

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: auth.organizationId,
    action: 'shipment.book',
    resource: 'shipment',
    resourceId: String(shipment._id),
    outcome: 'success',
    req,
    metadata: { awb: shipment.awb, courierCode: selectedRate.courierCode, totalCharge: selectedRate.totalCharge },
  });

  await cacheStore.del(`dash:${auth.organizationId}`);
  return shipment.toObject();
}

export async function transitionShipmentStatus(
  organizationId: string,
  shipmentId: string,
  nextStatus: ShipmentStatus,
  location: string,
  description: string,
  source: 'system' | 'courier_webhook' | 'manual' | 'sync_job' = 'manual',
  actor?: AuthContext,
  req?: Request,
) {
  const shipment = await Shipment.findOne({ _id: shipmentId, organizationId });
  if (!shipment) throw Errors.notFound('Shipment');

  if (!canTransition(shipment.status, nextStatus)) {
    throw Errors.invalidTransition(shipment.status, nextStatus);
  }

  shipment.status = nextStatus;
  if (location) shipment.currentLocation = location;
  if (nextStatus === 'delivered') shipment.deliveredAt = new Date();
  await shipment.save();

  if (nextStatus === 'delivered') {
    await Order.updateOne({ _id: shipment.orderId }, { $set: { status: 'delivered' } });
  } else if (nextStatus === 'cancelled') {
    await Order.updateOne({ _id: shipment.orderId }, { $set: { status: 'ready_to_ship', shipmentId: null } });
    // Refund shipping charge automatically with idempotency key
    await postWalletLedger({
      organizationId,
      type: 'credit',
      category: 'shipment_refund',
      amount: shipment.totalCharge,
      idempotencyKey: `ship-refund:${shipment._id}`,
      referenceType: 'shipment',
      referenceId: shipment.awb,
      description: `Refund for cancelled shipment ${shipment.awb}`,
      createdBy: actor?.userId || null,
    });
  } else if (nextStatus === 'ndr') {
    const existingNdr = await NdrCase.findOne({
      shipmentId: shipment._id,
      status: { $in: ['open', 'reattempt_requested'] },
    });
    if (existingNdr) {
      existingNdr.attempts += 1;
      existingNdr.reason = description || existingNdr.reason;
      existingNdr.status = 'open';
      await existingNdr.save();
    } else {
      await NdrCase.create({
        organizationId,
        shipmentId: shipment._id,
        awb: shipment.awb,
        reason: description || 'Customer unavailable at delivery address',
        attempts: 1,
        status: 'open',
      });
    }
  }

  await TrackingEvent.create({
    organizationId,
    shipmentId: shipment._id,
    awb: shipment.awb,
    status: nextStatus,
    title: STATUS_TITLES[nextStatus],
    description: description || STATUS_TITLES[nextStatus],
    location: location || shipment.currentLocation || '',
    source,
    eventTime: new Date(),
  });

  if (actor) {
    await recordAudit({
      actorId: actor.userId,
      actorEmail: actor.email,
      organizationId,
      action: `shipment.status.${nextStatus}`,
      resource: 'shipment',
      resourceId: String(shipment._id),
      outcome: 'success',
      req,
      metadata: { awb: shipment.awb, location },
    });
  }

  await cacheStore.del(`dash:${organizationId}`);
  return shipment.toObject();
}

export async function listShipments(organizationId: string, query: Record<string, unknown>) {
  const { page, limit, skip } = parsePagination(query);
  const filter: Record<string, unknown> = { organizationId };

  if (query.status && typeof query.status === 'string') filter.status = query.status;
  if (query.courierCode && typeof query.courierCode === 'string') filter.courierCode = query.courierCode;
  if (query.search && typeof query.search === 'string') {
    const escaped = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { awb: { $regex: escaped, $options: 'i' } },
      { orderNumber: { $regex: escaped, $options: 'i' } },
      { 'deliverySnapshot.name': { $regex: escaped, $options: 'i' } },
    ];
  }

  const [items, total] = await Promise.all([
    Shipment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Shipment.countDocuments(filter),
  ]);

  return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

export async function getShipmentDetail(organizationId: string, idOrAwb: string) {
  const query = /^[0-9a-fA-F]{24}$/.test(idOrAwb)
    ? { _id: idOrAwb, organizationId }
    : { awb: idOrAwb.toUpperCase(), organizationId };

  const shipment = await Shipment.findOne(query).lean();
  if (!shipment) throw Errors.notFound('Shipment');

  const events = await TrackingEvent.find({ shipmentId: shipment._id }).sort({ eventTime: -1 }).lean();
  return { shipment, events, allowedNextStatuses: ALLOWED_TRANSITIONS[shipment.status] };
}
