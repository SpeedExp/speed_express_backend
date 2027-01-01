import { cacheStore } from '../config/redis';
import { Errors } from '../common/errors';
import { generateOrderNumber, normalizePhone, parsePagination } from '../common/normalize';
import type { AuthContext } from '../common/types';
import { calculateChargedWeightGrams } from '../integrations/courier/adapter';
import { Order, type IOrderItem } from '../models/Order';
import type { CourierCategory, ShipmentType } from '../models/CourierBarcode';
import { PickupAddress } from '../models/PickupAddress';
import { recordAudit } from './audit.service';
import { sendOrderCreatedEmails } from './emailNotification.service';
import type { Request } from 'express';

export interface CreateOrderInput {
  externalOrderId?: string;
  channel?: 'manual' | 'csv_bulk' | 'shopify' | 'woocommerce' | 'api';
  paymentMode: 'prepaid' | 'cod';
  courierCategory?: CourierCategory;
  shipmentType?: ShipmentType;
  preferredCourierCode?: string;
  tags?: string[];
  numberOfBoxes?: number;
  eWayBillNumber?: string;
  orderValue: number;
  codAmount?: number;
  customer: {
    name: string;
    phone: string;
    email?: string;
    addressLine1: string;
    addressLine2?: string;
    city: string;
    state: string;
    pincode: string;
  };
  pickupAddressId?: string;
  items: IOrderItem[];
  weightGrams: number;
  lengthCm: number;
  breadthCm: number;
  heightCm: number;
  notes?: string;
}

function normalizeTags(raw?: string[]): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const t of raw) {
    const val = String(t || '').replace(/\D/g, '').slice(0, 24);
    if (!val || seen.has(val)) continue;
    seen.add(val);
    clean.push(val);
    if (clean.length >= 8) break;
  }
  return clean;
}

export async function createOrder(auth: AuthContext, input: CreateOrderInput, req?: Request) {
  const { volumetricWeightGrams, chargedWeightGrams } = calculateChargedWeightGrams(
    input.weightGrams,
    input.lengthCm,
    input.breadthCm,
    input.heightCm,
  );

  let pickupAddressId = input.pickupAddressId || null;
  if (pickupAddressId) {
    const pickup = await PickupAddress.findOne({
      _id: pickupAddressId,
      organizationId: auth.organizationId,
      isActive: true,
    }).lean();
    if (!pickup) throw Errors.notFound('Pickup address');
  } else {
    const defaultPickup = await PickupAddress.findOne({
      organizationId: auth.organizationId,
      isDefault: true,
      isActive: true,
    }).lean();
    if (defaultPickup) pickupAddressId = String(defaultPickup._id);
  }

  const codAmount = input.paymentMode === 'cod' ? input.codAmount ?? input.orderValue : 0;
  const inferredShipmentType: ShipmentType =
    chargedWeightGrams <= 500
      ? 'document'
      : chargedWeightGrams <= 1000
        ? '1_kg'
        : '1_5_kg';

  const order = await Order.create({
    organizationId: auth.organizationId,
    orderNumber: generateOrderNumber(),
    externalOrderId: input.externalOrderId || '',
    channel: input.channel || 'manual',
    status: 'ready_to_ship',
    paymentMode: input.paymentMode,
    courierCategory: input.courierCategory ?? 'by_road',
    shipmentType: input.shipmentType ?? inferredShipmentType,
    preferredCourierCode: (input.preferredCourierCode ?? '').trim().toLowerCase(),
    tags: normalizeTags(input.tags),
    numberOfBoxes: Math.max(1, Math.min(50, Math.round(input.numberOfBoxes ?? 1))),
    eWayBillNumber: (input.eWayBillNumber ?? '').trim(),
    orderValue: input.orderValue,
    codAmount,
    customer: {
      ...input.customer,
      phone: normalizePhone(input.customer.phone),
    },
    pickupAddressId,
    items: input.items,
    packageDetails: {
      weightGrams: input.weightGrams,
      lengthCm: input.lengthCm,
      breadthCm: input.breadthCm,
      heightCm: input.heightCm,
      volumetricWeightGrams,
      chargedWeightGrams,
    },
    notes: input.notes || '',
    createdBy: auth.userId,
  });

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: auth.organizationId,
    action: 'order.create',
    resource: 'order',
    resourceId: String(order._id),
    outcome: 'success',
    req,
    metadata: { orderNumber: order.orderNumber, paymentMode: order.paymentMode },
  });

  await cacheStore.del(`dash:${auth.organizationId}`);

  void sendOrderCreatedEmails({
    organizationId: auth.organizationId,
    organizationName: auth.organizationName,
    sellerName: auth.name,
    sellerEmail: auth.email,
    orderNumber: order.orderNumber,
    paymentMode: order.paymentMode,
    orderValue: order.orderValue,
    codAmount: order.codAmount,
    numberOfBoxes: order.numberOfBoxes ?? 1,
    tags: Array.isArray(order.tags) ? order.tags : [],
    chargedWeightGrams: order.packageDetails.chargedWeightGrams,
    lengthCm: order.packageDetails.lengthCm,
    breadthCm: order.packageDetails.breadthCm,
    heightCm: order.packageDetails.heightCm,
    customer: {
      name: order.customer.name,
      phone: order.customer.phone,
      email: order.customer.email,
      addressLine1: order.customer.addressLine1,
      city: order.customer.city,
      state: order.customer.state,
      pincode: order.customer.pincode,
    },
    items: order.items.map((item) => ({
      name: item.name,
      sku: item.sku,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    })),
  });

  return order.toObject();
}

export async function bulkCreateOrders(auth: AuthContext, rows: CreateOrderInput[], req?: Request) {
  const created = [];
  const failed: Array<{ index: number; error: string }> = [];

  for (let i = 0; i < rows.length; i++) {
    try {
      const order = await createOrder(auth, { ...rows[i], channel: 'csv_bulk' }, req);
      created.push(order);
    } catch (err) {
      failed.push({ index: i, error: err instanceof Error ? err.message : 'Invalid row' });
    }
  }

  return { createdCount: created.length, failedCount: failed.length, created, failed };
}

export async function listOrders(organizationId: string, query: Record<string, unknown>) {
  const { page, limit, skip } = parsePagination(query);
  const filter: Record<string, unknown> = { organizationId };

  if (query.status && typeof query.status === 'string') {
    filter.status = query.status;
  }
  if (query.paymentMode && (query.paymentMode === 'prepaid' || query.paymentMode === 'cod')) {
    filter.paymentMode = query.paymentMode;
  }
  if (query.search && typeof query.search === 'string') {
    const escaped = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { orderNumber: { $regex: escaped, $options: 'i' } },
      { 'customer.name': { $regex: escaped, $options: 'i' } },
      { 'customer.pincode': { $regex: escaped, $options: 'i' } },
      { 'customer.city': { $regex: escaped, $options: 'i' } },
      { tags: { $regex: escaped, $options: 'i' } },
    ];
  }

  const [items, total] = await Promise.all([
    Order.find(filter)
      .populate(
        'shipmentId',
        'awb status serviceName courierName shippingCharge codCharge gstAmount totalCharge numberOfBoxes pieceAwbs tags estimatedDeliveryDate',
      )
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
  ]);

  return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

export async function getOrderById(organizationId: string, orderId: string) {
  const order = await Order.findOne({ _id: orderId, organizationId }).lean();
  if (!order) throw Errors.notFound('Order');
  return order;
}

export async function updateOrder(
  auth: AuthContext,
  orderId: string,
  input: Partial<CreateOrderInput>,
  req?: Request,
) {
  const order = await Order.findOne({ _id: orderId, organizationId: auth.organizationId });
  if (!order) throw Errors.notFound('Order');

  // Strict business rule: sellers can ONLY edit orders before an AWB is booked or order is cancelled/delivered
  if (
    order.shipmentId ||
    !['pending', 'ready_to_ship'].includes(order.status)
  ) {
    throw Errors.conflict(
      'Only unbooked orders (Pending or Ready to Ship) can be edited. Orders that are already booked, delivered, or cancelled cannot be modified.',
      'ORDER_NOT_EDITABLE',
    );
  }

  const changedFields: string[] = [];

  if (input.paymentMode !== undefined) {
    order.paymentMode = input.paymentMode;
    changedFields.push('paymentMode');
  }
  if (input.courierCategory !== undefined) {
    order.courierCategory = input.courierCategory;
    changedFields.push('courierCategory');
  }
  if (input.shipmentType !== undefined) {
    order.shipmentType = input.shipmentType;
    changedFields.push('shipmentType');
  }
  if (input.preferredCourierCode !== undefined) {
    order.preferredCourierCode = input.preferredCourierCode.trim().toLowerCase();
    changedFields.push('preferredCourierCode');
  }
  if (input.tags !== undefined) {
    order.tags = normalizeTags(input.tags);
    changedFields.push('tags');
  }
  if (input.numberOfBoxes !== undefined) {
    order.numberOfBoxes = Math.max(1, Math.min(50, Math.round(input.numberOfBoxes)));
    changedFields.push('numberOfBoxes');
  }
  if (input.eWayBillNumber !== undefined) {
    order.eWayBillNumber = input.eWayBillNumber.trim();
    changedFields.push('eWayBillNumber');
  }
  if (input.orderValue !== undefined) {
    order.orderValue = input.orderValue;
    changedFields.push('orderValue');
  }
  if (order.paymentMode === 'prepaid') {
    order.codAmount = 0;
  } else if (input.codAmount !== undefined) {
    order.codAmount = input.codAmount;
    changedFields.push('codAmount');
  } else if (order.codAmount === 0) {
    order.codAmount = order.orderValue;
  }

  if (input.customer) {
    order.customer = {
      name: input.customer.name.trim(),
      phone: normalizePhone(input.customer.phone),
      email: (input.customer.email ?? '').trim().toLowerCase(),
      addressLine1: input.customer.addressLine1.trim(),
      addressLine2: (input.customer.addressLine2 ?? '').trim(),
      city: input.customer.city.trim(),
      state: input.customer.state.trim(),
      pincode: input.customer.pincode.trim(),
    };
    changedFields.push('customer');
  }

  if (input.items && input.items.length > 0) {
    order.items = input.items;
    changedFields.push('items');
  }

  if (
    input.weightGrams !== undefined ||
    input.lengthCm !== undefined ||
    input.breadthCm !== undefined ||
    input.heightCm !== undefined
  ) {
    const w = input.weightGrams ?? order.packageDetails.weightGrams;
    const l = input.lengthCm ?? order.packageDetails.lengthCm;
    const b = input.breadthCm ?? order.packageDetails.breadthCm;
    const h = input.heightCm ?? order.packageDetails.heightCm;
    const { volumetricWeightGrams, chargedWeightGrams } = calculateChargedWeightGrams(w, l, b, h);
    order.packageDetails = {
      weightGrams: w,
      lengthCm: l,
      breadthCm: b,
      heightCm: h,
      volumetricWeightGrams,
      chargedWeightGrams,
    };
    changedFields.push('packageDetails');
  }

  if (input.notes !== undefined) {
    order.notes = input.notes.trim();
    changedFields.push('notes');
  }

  await order.save();
  await cacheStore.del(`dash:${auth.organizationId}`);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: auth.organizationId,
    action: 'order.update',
    resource: 'order',
    resourceId: String(order._id),
    outcome: 'success',
    req,
    metadata: { orderNumber: order.orderNumber, changedFields },
  });

  return order.toObject();
}

export async function cancelOrder(auth: AuthContext, orderId: string, req?: Request) {
  const order = await Order.findOne({ _id: orderId, organizationId: auth.organizationId });
  if (!order) throw Errors.notFound('Order');
  if (order.status === 'booked' || order.status === 'delivered') {
    throw Errors.conflict('Cannot cancel an order that is already booked or delivered. Cancel the shipment instead.');
  }
  order.status = 'cancelled';
  await order.save();
  await cacheStore.del(`dash:${auth.organizationId}`);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: auth.organizationId,
    action: 'order.cancel',
    resource: 'order',
    resourceId: String(order._id),
    outcome: 'success',
    req,
  });

  return order.toObject();
}
