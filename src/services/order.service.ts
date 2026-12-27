import { cacheStore } from '../config/redis';
import { Errors } from '../common/errors';
import { generateOrderNumber, normalizePhone, parsePagination } from '../common/normalize';
import type { AuthContext } from '../common/types';
import { calculateChargedWeightGrams } from '../integrations/courier/adapter';
import { Order, type IOrderItem } from '../models/Order';
import { PickupAddress } from '../models/PickupAddress';
import { recordAudit } from './audit.service';
import type { Request } from 'express';

export interface CreateOrderInput {
  externalOrderId?: string;
  channel?: 'manual' | 'csv_bulk' | 'shopify' | 'woocommerce' | 'api';
  paymentMode: 'prepaid' | 'cod';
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

  const order = await Order.create({
    organizationId: auth.organizationId,
    orderNumber: generateOrderNumber(),
    externalOrderId: input.externalOrderId || '',
    channel: input.channel || 'manual',
    status: 'ready_to_ship',
    paymentMode: input.paymentMode,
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
    ];
  }

  const [items, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);

  return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

export async function getOrderById(organizationId: string, orderId: string) {
  const order = await Order.findOne({ _id: orderId, organizationId }).lean();
  if (!order) throw Errors.notFound('Order');
  return order;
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
