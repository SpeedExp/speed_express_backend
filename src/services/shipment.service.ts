import type { Request } from 'express';
import { cacheStore } from '../config/redis';
import { Errors } from '../common/errors';
import { parsePagination } from '../common/normalize';
import type { AuthContext } from '../common/types';
import { courierAdapter } from '../integrations/courier/mockExpress';
import { Order } from '../models/Order';
import { Organization } from '../models/Organization';
import { nextInvoiceNumber } from '../models/Counter';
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
import {
  sendShipmentBookedEmails,
  sendShipmentStatusNotificationEmail,
} from './emailNotification.service';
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
  courierCode?: string,
  req?: Request,
  options?: {
    pickupAddressId?: string;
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

  let pickup = options?.pickupAddressId
    ? await PickupAddress.findOne({
        _id: options.pickupAddressId,
        organizationId: auth.organizationId,
        isActive: true,
      }).lean()
    : order.pickupAddressId
      ? await PickupAddress.findOne({
          _id: order.pickupAddressId,
          organizationId: auth.organizationId,
          isActive: true,
        }).lean()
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

  const inferredType: ShipmentType =
    order.packageDetails.chargedWeightGrams <= 500
      ? 'document'
      : order.packageDetails.chargedWeightGrams <= 1000
        ? '1_kg'
        : '1_5_kg';
  const requestedCategory: CourierCategory | undefined =
    options?.courierCategory ?? order.courierCategory;
  const resolvedShipmentType: ShipmentType =
    options?.shipmentType ?? order.shipmentType ?? inferredType;

  // Auto-select order's preferred courier partner, or lowest-priced serviceable carrier matching Category & Shipment Type
  const effectiveCourierCode = courierCode || order.preferredCourierCode || undefined;
  const selectedRate = effectiveCourierCode
    ? rates.find((r) => r.courierCode === effectiveCourierCode)
    : rates.find(
        (r) =>
          r.serviceable &&
          (!requestedCategory || r.courierCategory === requestedCategory) &&
          (r.availableShipmentTypes.length === 0 ||
            r.availableShipmentTypes.includes(resolvedShipmentType)),
      );

  if (!selectedRate || !selectedRate.serviceable) {
    if (!effectiveCourierCode && requestedCategory) {
      throw Errors.badRequest(
        `No active serviceable courier configured for ${CATEGORY_LABELS[requestedCategory]} — ${SHIPMENT_TYPE_LABELS[resolvedShipmentType]}.`,
        undefined,
        'NO_COURIER_FOR_CATEGORY',
      );
    }
    throw Errors.badRequest('Selected courier is not serviceable for this route.');
  }

  // Strictly resolve Courier Category & Shipment Type (never fall back across categories!)
  const resolvedCategory: CourierCategory =
    requestedCategory ?? selectedRate.courierCategory;

  if (options?.courierCategory && options.courierCategory !== selectedRate.courierCategory) {
    throw Errors.badRequest(
      `Selected courier "${selectedRate.serviceName}" belongs to ${CATEGORY_LABELS[selectedRate.courierCategory]}, not ${CATEGORY_LABELS[options.courierCategory]}.`,
      undefined,
      'CATEGORY_MISMATCH',
    );
  }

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
    const boxCount = Math.max(1, Math.min(50, Math.round(order.numberOfBoxes ?? 1)));
    const pieceAwbs =
      boxCount === 1
        ? [assignedAwb]
        : Array.from(
            { length: boxCount },
            (_, idx) => `${assignedAwb}-${String(idx + 1).padStart(3, '0')}`,
          );

    const normalizeState = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
    const isIntraState =
      normalizeState(pickup.state || '') !== '' &&
      normalizeState(pickup.state || '') === normalizeState(order.customer.state || '');
    const round2 = (n: number) => Math.round(n * 100) / 100;
    const cgstAmount = isIntraState ? round2(selectedRate.gstAmount / 2) : 0;
    const sgstAmount = isIntraState ? round2(selectedRate.gstAmount - cgstAmount) : 0;
    const igstAmount = isIntraState ? 0 : round2(selectedRate.gstAmount);

    const hubCode = (city: string, pincode: string) =>
      `${(city || 'X').trim().charAt(0).toUpperCase()}${(pincode || '00').slice(0, 2)}`;
    const originHubCode = hubCode(pickup.city, pickup.pincode);
    const destHubCode = hubCode(order.customer.city, order.customer.pincode);
    const routingCode = `${originHubCode}-${destHubCode}-`;
    const serviceBadge =
      selectedRate.courierCategory === 'premium' || selectedRate.mode === 'air' ? '7X' : '7';
    const invoiceDate = new Date();
    const invoiceNumber = await nextInvoiceNumber(invoiceDate);

    shipment = await Shipment.create({
      organizationId: auth.organizationId,
      orderId: order._id,
      orderNumber: order.orderNumber,
      awb: assignedAwb,
      numberOfBoxes: boxCount,
      pieceAwbs,
      tags: Array.isArray(order.tags) ? order.tags : [],
      invoiceNumber,
      invoiceDate,
      mode: selectedRate.mode,
      originHubCode,
      destHubCode,
      routingCode,
      serviceBadge,
      eWayBillNumber: order.eWayBillNumber || '',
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
      gstBreakdown: {
        isIntraState,
        taxRate: 18,
        cgstAmount,
        sgstAmount,
        igstAmount,
      },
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

  void sendShipmentBookedEmails({
    organizationId: auth.organizationId,
    organizationName: auth.organizationName,
    sellerName: auth.name,
    sellerEmail: auth.email,
    orderNumber: order.orderNumber,
    awb: shipment.awb,
    pieceAwbs: shipment.pieceAwbs ?? [shipment.awb],
    numberOfBoxes: shipment.numberOfBoxes ?? 1,
    tags: shipment.tags ?? [],
    invoiceNumber: shipment.invoiceNumber || order.orderNumber,
    invoiceDate: shipment.invoiceDate || new Date(),
    courierName: shipment.courierName,
    serviceName: shipment.serviceName,
    mode: shipment.mode || 'surface',
    paymentMode: shipment.paymentMode,
    codAmount: shipment.codAmount,
    orderValue: order.orderValue,
    chargedWeightGrams: shipment.chargedWeightGrams,
    estimatedDeliveryDate: shipment.estimatedDeliveryDate || new Date(selectedRate.estimatedDeliveryDate),
    shippingCharge: shipment.shippingCharge,
    codCharge: shipment.codCharge,
    gstAmount: shipment.gstAmount,
    totalCharge: shipment.totalCharge,
    isIntraState: Boolean(shipment.gstBreakdown?.isIntraState),
    cgstAmount: shipment.gstBreakdown?.cgstAmount ?? 0,
    sgstAmount: shipment.gstBreakdown?.sgstAmount ?? 0,
    igstAmount: shipment.gstBreakdown?.igstAmount ?? 0,
    customerEmail: order.customer.email,
    deliverySnapshot: {
      name: shipment.deliverySnapshot.name,
      phone: shipment.deliverySnapshot.phone,
      addressLine1: shipment.deliverySnapshot.addressLine1,
      city: shipment.deliverySnapshot.city,
      state: shipment.deliverySnapshot.state,
      pincode: shipment.deliverySnapshot.pincode,
    },
    items: order.items.map((item) => ({
      name: item.name,
      sku: item.sku,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    })),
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

  void sendShipmentStatusNotificationEmail({
    organizationId,
    createdByUserId: shipment.createdBy ? String(shipment.createdBy) : null,
    orderNumber: shipment.orderNumber,
    awb: shipment.awb,
    status: nextStatus,
    location: location || shipment.currentLocation || '',
    description: description || STATUS_TITLES[nextStatus],
  });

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
      { pieceAwbs: { $regex: escaped, $options: 'i' } },
      { tags: { $regex: escaped, $options: 'i' } },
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

async function buildShipmentDetail(shipment: Record<string, any>) {
  const [events, order, org] = await Promise.all([
    TrackingEvent.find({ shipmentId: shipment._id }).sort({ eventTime: -1 }).lean(),
    Order.findById(shipment.orderId)
      .select(
        'orderValue codAmount notes items tags numberOfBoxes eWayBillNumber packageDetails courierCategory shipmentType createdAt',
      )
      .lean(),
    Organization.findById(shipment.organizationId)
      .select('name gstin pan billing supportEmail supportPhone')
      .lean(),
  ]);

  const normState = (s?: string) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const fallbackIntra =
    normState(shipment.pickupSnapshot?.state) !== '' &&
    normState(shipment.pickupSnapshot?.state) === normState(shipment.deliverySnapshot?.state);
  const round2 = (n: number) => Math.round(n * 100) / 100;
  const gstAmt = shipment.gstAmount ?? 0;
  const gstBreakdown =
    shipment.gstBreakdown && typeof shipment.gstBreakdown.taxRate === 'number'
      ? shipment.gstBreakdown
      : {
          isIntraState: fallbackIntra,
          taxRate: 18,
          cgstAmount: fallbackIntra ? round2(gstAmt / 2) : 0,
          sgstAmount: fallbackIntra ? round2(gstAmt - round2(gstAmt / 2)) : 0,
          igstAmount: fallbackIntra ? 0 : round2(gstAmt),
        };
  const hubCode = (city?: string, pin?: string) =>
    `${(city || 'X').trim().charAt(0).toUpperCase()}${(pin || '00').slice(0, 2)}`;
  const originHubCode =
    shipment.originHubCode ||
    hubCode(shipment.pickupSnapshot?.city, shipment.pickupSnapshot?.pincode);
  const destHubCode =
    shipment.destHubCode ||
    hubCode(shipment.deliverySnapshot?.city, shipment.deliverySnapshot?.pincode);

  return {
    shipment: {
      ...shipment,
      numberOfBoxes: shipment.numberOfBoxes ?? order?.numberOfBoxes ?? 1,
      pieceAwbs:
        Array.isArray(shipment.pieceAwbs) && shipment.pieceAwbs.length > 0
          ? shipment.pieceAwbs
          : [shipment.awb],
      tags:
        Array.isArray(shipment.tags) && shipment.tags.length > 0
          ? shipment.tags
          : order?.tags ?? [],
      invoiceNumber: shipment.invoiceNumber || `SX-REF-${shipment.orderNumber}`,
      invoiceDate: shipment.invoiceDate || shipment.createdAt,
      mode:
        shipment.mode ||
        (shipment.courierCategory === 'by_air' ||
        shipment.courierCategory === 'premium' ||
        /air|priority|apex/i.test(shipment.serviceName)
          ? 'air'
          : 'surface'),
      originHubCode,
      destHubCode,
      routingCode: shipment.routingCode || `${originHubCode}-${destHubCode}-`,
      serviceBadge:
        shipment.serviceBadge ||
        (shipment.courierCategory === 'premium' ||
        shipment.courierCategory === 'by_air' ||
        /air|priority|apex/i.test(shipment.serviceName)
          ? '7X'
          : '7'),
      eWayBillNumber: shipment.eWayBillNumber || order?.eWayBillNumber || '',
      gstBreakdown,
    },
    order: order ?? null,
    organization: org ?? null,
    events,
    allowedNextStatuses: ALLOWED_TRANSITIONS[shipment.status as ShipmentStatus] ?? [],
  };
}

export async function getShipmentDetail(organizationId: string, idOrAwb: string) {
  const normalized = idOrAwb.toUpperCase();
  const query = /^[0-9a-fA-F]{24}$/.test(idOrAwb)
    ? { _id: idOrAwb, organizationId }
    : { $or: [{ awb: normalized }, { pieceAwbs: normalized }], organizationId };

  const shipment = await Shipment.findOne(query).lean();
  if (!shipment) throw Errors.notFound('Shipment');
  return buildShipmentDetail(shipment);
}

export async function getShipmentDetailAdmin(idOrAwb: string) {
  const normalized = idOrAwb.toUpperCase();
  const query = /^[0-9a-fA-F]{24}$/.test(idOrAwb)
    ? { _id: idOrAwb }
    : { $or: [{ awb: normalized }, { pieceAwbs: normalized }] };

  const shipment = await Shipment.findOne(query).lean();
  if (!shipment) throw Errors.notFound('Shipment');
  return buildShipmentDetail(shipment);
}
