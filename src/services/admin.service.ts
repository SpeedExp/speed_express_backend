import type { Request } from 'express';
import { Types } from 'mongoose';
import { Errors } from '../common/errors';
import { generateTicketNumber, parsePagination } from '../common/normalize';
import type { AuthContext } from '../common/types';
import { isDatabaseHealthy } from '../config/database';
import { cacheStore } from '../config/redis';
import { calculateChargedWeightGrams } from '../integrations/courier/adapter';
import { ensureDefaultRateCards } from '../integrations/courier/mockExpress';
import { AuditLog } from '../models/AuditLog';
import { CourierBarcode, type CourierCategory, type ShipmentType } from '../models/CourierBarcode';
import { CourierRateCard } from '../models/CourierRateCard';
import { Membership } from '../models/Membership';
import { NdrCase } from '../models/NdrCase';
import { Order, type IOrderItem, type OrderStatus, type PaymentMode } from '../models/Order';
import { Organization } from '../models/Organization';
import { Shipment } from '../models/Shipment';
import { SupportTicket } from '../models/SupportTicket';
import { User } from '../models/User';
import { WalletTransaction } from '../models/WalletTransaction';
import { getQueueStatus } from '../queues/queues';
import { getEffectiveAdminPermissions, resolveAccountType } from '../permissions/rbac';
import { recordAudit } from './audit.service';
import { postWalletLedger } from './wallet.service';

export async function getEnhancedAdminOverview() {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
  sevenDaysAgo.setHours(0, 0, 0, 0);

  const [
    totalOrgs,
    totalUsers,
    totalOrders,
    ordersToday,
    totalShipments,
    openNdrs,
    openTickets,
    volumeAgg,
    walletLiabilityAgg,
    codAgg,
    dailyTrendAgg,
    courierMixAgg,
    recentOrgs,
    recentAudits,
  ] = await Promise.all([
    Organization.countDocuments(),
    User.countDocuments(),
    Order.countDocuments(),
    Order.countDocuments({ createdAt: { $gte: startOfToday } }),
    Shipment.countDocuments(),
    NdrCase.countDocuments({ status: { $in: ['open', 'reattempt_requested'] } }),
    SupportTicket.countDocuments({ status: { $in: ['open', 'in_progress'] } }),
    WalletTransaction.aggregate([
      { $match: { category: 'shipment_charge', status: 'completed' } },
      { $group: { _id: null, gmv: { $sum: '$amount' } } },
    ]),
    Organization.aggregate([{ $group: { _id: null, total: { $sum: '$walletBalance' } } }]),
    Shipment.aggregate([
      {
        $match: {
          paymentMode: 'cod',
          status: { $in: ['booked', 'pickup_scheduled', 'picked_up', 'in_transit', 'out_for_delivery'] },
        },
      },
      { $group: { _id: null, total: { $sum: '$codAmount' } } },
    ]),
    Order.aggregate([
      { $match: { createdAt: { $gte: sevenDaysAgo } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          orders: { $sum: 1 },
          value: { $sum: '$orderValue' },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Shipment.aggregate([
      { $group: { _id: '$serviceName', count: { $sum: 1 }, revenue: { $sum: '$totalCharge' } } },
      { $sort: { count: -1 } },
    ]),
    Organization.find()
      .sort({ createdAt: -1 })
      .limit(10)
      .select('name slug plan status walletBalance createdAt')
      .lean(),
    AuditLog.find().sort({ createdAt: -1 }).limit(15).lean(),
  ]);

  const dailyMap = new Map(dailyTrendAgg.map((d) => [d._id, d]));
  const trend: Array<{ date: string; label: string; orders: number; value: number }> = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const row = dailyMap.get(key);
    trend.push({
      date: key,
      label: d.toLocaleDateString('en-IN', { weekday: 'short' }),
      orders: row?.orders ?? 0,
      value: Math.round((row?.value ?? 0) * 100) / 100,
    });
  }

  return {
    metrics: {
      totalOrganizations: totalOrgs,
      totalUsers,
      totalOrders,
      ordersToday,
      totalShipments,
      openNdrs,
      openTickets,
      platformShippingRevenue: Math.round((volumeAgg[0]?.gmv ?? 0) * 100) / 100,
      totalWalletLiability: Math.round((walletLiabilityAgg[0]?.total ?? 0) * 100) / 100,
      activeCodPipeline: Math.round((codAgg[0]?.total ?? 0) * 100) / 100,
    },
    trend,
    courierMix: courierMixAgg.map((c) => ({
      serviceName: c._id,
      shipments: c.count,
      revenue: Math.round((c.revenue ?? 0) * 100) / 100,
    })),
    systemHealth: {
      database: isDatabaseHealthy() ? 'connected' : 'disconnected',
      cacheMode: cacheStore.getMode(),
      queueMode: getQueueStatus().mode,
      uptimeSeconds: Math.round(process.uptime()),
    },
    organizations: recentOrgs,
    auditLogs: recentAudits,
  };
}

export async function listAllOrdersAdmin(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePagination(query, 25);
  const filter: Record<string, unknown> = {};

  if (query.status && typeof query.status === 'string') filter.status = query.status;
  if (query.paymentMode && (query.paymentMode === 'prepaid' || query.paymentMode === 'cod')) {
    filter.paymentMode = query.paymentMode;
  }
  if (query.organizationId && typeof query.organizationId === 'string' && Types.ObjectId.isValid(query.organizationId)) {
    filter.organizationId = query.organizationId;
  }
  if (query.search && typeof query.search === 'string') {
    const escaped = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { orderNumber: { $regex: escaped, $options: 'i' } },
      { 'customer.name': { $regex: escaped, $options: 'i' } },
      { 'customer.city': { $regex: escaped, $options: 'i' } },
      { 'customer.pincode': { $regex: escaped, $options: 'i' } },
      { tags: { $regex: escaped, $options: 'i' } },
    ];
  }

  const [items, total, statusCounts, valueAgg] = await Promise.all([
    Order.find(filter)
      .populate('organizationId', 'name slug')
      .populate('createdBy', 'name email')
      .populate('shipmentId', 'awb status serviceName totalCharge shippingCharge codCharge gstAmount numberOfBoxes pieceAwbs tags')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments(filter),
    Order.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Order.aggregate([
      { $match: filter },
      { $group: { _id: null, totalValue: { $sum: '$orderValue' }, codValue: { $sum: '$codAmount' } } },
    ]),
  ]);

  return {
    items,
    summary: {
      totalOrderValue: Math.round((valueAgg[0]?.totalValue ?? 0) * 100) / 100,
      totalCodValue: Math.round((valueAgg[0]?.codValue ?? 0) * 100) / 100,
      byStatus: Object.fromEntries(statusCounts.map((s) => [s._id, s.count])),
    },
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export async function updateOrderAdmin(
  auth: AuthContext,
  orderId: string,
  input: {
    status?: OrderStatus;
    paymentMode?: PaymentMode;
    courierCategory?: CourierCategory;
    shipmentType?: ShipmentType;
    preferredCourierCode?: string;
    tags?: string[];
    numberOfBoxes?: number;
    eWayBillNumber?: string;
    orderValue?: number;
    codAmount?: number;
    customer?: {
      name: string;
      phone: string;
      email?: string;
      addressLine1: string;
      addressLine2?: string;
      city: string;
      state: string;
      pincode: string;
    };
    items?: IOrderItem[];
    packageDetails?: {
      weightGrams: number;
      lengthCm: number;
      breadthCm: number;
      heightCm: number;
    };
    notes?: string;
  },
  req?: Request,
) {
  if (!Types.ObjectId.isValid(orderId)) throw Errors.badRequest('Invalid order ID');
  const order = await Order.findById(orderId);
  if (!order) throw Errors.notFound('Order');

  const changedFields: string[] = [];

  if (input.status !== undefined) {
    order.status = input.status;
    changedFields.push('status');
  }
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
    const seen = new Set<string>();
    order.tags = input.tags
      .map((t) => String(t || '').replace(/\D/g, '').slice(0, 24))
      .filter((t) => {
        if (!t || seen.has(t)) return false;
        seen.add(t);
        return true;
      })
      .slice(0, 8);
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
  if (input.paymentMode === 'prepaid' || order.paymentMode === 'prepaid') {
    order.codAmount = 0;
  } else if (input.codAmount !== undefined) {
    order.codAmount = input.codAmount;
    changedFields.push('codAmount');
  } else if (input.paymentMode === 'cod' && order.codAmount === 0) {
    order.codAmount = order.orderValue;
    changedFields.push('codAmount');
  }
  if (input.customer) {
    order.customer = {
      name: input.customer.name.trim(),
      phone: input.customer.phone.trim(),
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
    order.items = input.items.map((item) => ({
      name: item.name.trim(),
      sku: (item.sku ?? '').trim(),
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      weightGrams: item.weightGrams ?? 250,
    }));
    changedFields.push('items');
  }
  if (input.packageDetails) {
    const { weightGrams, lengthCm, breadthCm, heightCm } = input.packageDetails;
    const { volumetricWeightGrams, chargedWeightGrams } = calculateChargedWeightGrams(
      weightGrams,
      lengthCm,
      breadthCm,
      heightCm,
    );
    order.packageDetails = {
      weightGrams,
      lengthCm,
      breadthCm,
      heightCm,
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

  // Keep linked Shipment in sync when Admin edits tags or E-Way Bill on a booked order
  if (order.shipmentId) {
    const shipmentSync: Record<string, unknown> = {};
    if (input.tags !== undefined) shipmentSync.tags = order.tags;
    if (input.eWayBillNumber !== undefined) shipmentSync.eWayBillNumber = order.eWayBillNumber;
    if (Object.keys(shipmentSync).length > 0) {
      await Shipment.updateOne({ _id: order.shipmentId }, { $set: shipmentSync });
    }
  }

  await cacheStore.del(`dash:${String(order.organizationId)}`);

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: String(order.organizationId),
    action: 'admin.order.update',
    resource: 'order',
    resourceId: String(order._id),
    outcome: 'success',
    req,
    metadata: { orderNumber: order.orderNumber, changedFields },
  });

  return Order.findById(order._id)
    .populate('organizationId', 'name slug')
    .populate('createdBy', 'name email')
    .populate('shipmentId', 'awb status serviceName totalCharge shippingCharge codCharge gstAmount numberOfBoxes pieceAwbs tags')
    .lean();
}

export async function listAllShipmentsAdmin(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePagination(query, 25);
  const filter: Record<string, unknown> = {};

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
    Shipment.find(filter)
      .populate('organizationId', 'name slug')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Shipment.countDocuments(filter),
  ]);

  return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

export async function listAllUsersAdmin(query: Record<string, unknown>) {
  const filter: Record<string, unknown> = {};
  if (query.status && typeof query.status === 'string') filter.status = query.status;
  if (query.search && typeof query.search === 'string') {
    const escaped = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { name: { $regex: escaped, $options: 'i' } },
      { email: { $regex: escaped, $options: 'i' } },
      { phone: { $regex: escaped, $options: 'i' } },
    ];
  }

  const [users, memberships, orderStats, spendStats] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).limit(100).lean(),
    Membership.find().populate('organizationId', 'name slug walletBalance plan status').lean(),
    Order.aggregate([{ $group: { _id: '$createdBy', count: { $sum: 1 } } }]),
    WalletTransaction.aggregate([
      { $match: { category: 'shipment_charge', status: 'completed' } },
      { $group: { _id: '$createdBy', total: { $sum: '$amount' } } },
    ]),
  ]);

  const orderMap = new Map(orderStats.map((o) => [String(o._id), o.count]));
  const spendMap = new Map(spendStats.map((s) => [String(s._id), s.total]));

  const items = users
    .map((u) => {
      const accountType = resolveAccountType(u);
      const adminPermissions = getEffectiveAdminPermissions(accountType, u.adminPermissions);
      const userMemberships = memberships.filter((m) => String(m.userId) === String(u._id));
      return {
        ...u,
        accountType,
        adminPermissions,
        isSuperAdmin: accountType === 'super_admin',
        ordersCount: orderMap.get(String(u._id)) ?? 0,
        shippingSpend: Math.round((spendMap.get(String(u._id)) ?? 0) * 100) / 100,
        organizations: userMemberships
          .filter((m) => m.organizationId)
          .map((m) => {
            const org = m.organizationId as unknown as {
              _id: Types.ObjectId;
              name: string;
              slug: string;
              walletBalance: number;
              plan: string;
            };
            return {
              organizationId: String(org._id),
              name: org.name,
              role: m.role,
              walletBalance: org.walletBalance,
              plan: org.plan,
            };
          }),
      };
    })
    .filter((u) => {
      if (
        query.accountType &&
        typeof query.accountType === 'string' &&
        ['super_admin', 'admin', 'employee', 'seller'].includes(query.accountType)
      ) {
        return u.accountType === query.accountType;
      }
      return true;
    });

  return { items };
}

export async function listAllOrganizationsAdmin() {
  const [orgs, orderCounts, shipmentCounts] = await Promise.all([
    Organization.find().sort({ createdAt: -1 }).limit(100).lean(),
    Order.aggregate([{ $group: { _id: '$organizationId', count: { $sum: 1 } } }]),
    Shipment.aggregate([{ $group: { _id: '$organizationId', count: { $sum: 1 }, revenue: { $sum: '$totalCharge' } } }]),
  ]);

  const orderMap = new Map(orderCounts.map((o) => [String(o._id), o.count]));
  const shipMap = new Map(shipmentCounts.map((s) => [String(s._id), s]));

  return {
    items: orgs.map((o) => ({
      ...o,
      ordersCount: orderMap.get(String(o._id)) ?? 0,
      shipmentsCount: shipMap.get(String(o._id))?.count ?? 0,
      shippingRevenue: Math.round((shipMap.get(String(o._id))?.revenue ?? 0) * 100) / 100,
    })),
  };
}

export async function listAllTransactionsAdmin(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePagination(query, 30);
  const filter: Record<string, unknown> = {};

  if (query.type && (query.type === 'credit' || query.type === 'debit')) filter.type = query.type;
  if (query.category && typeof query.category === 'string') filter.category = query.category;
  if (query.organizationId && typeof query.organizationId === 'string' && Types.ObjectId.isValid(query.organizationId)) {
    filter.organizationId = new Types.ObjectId(query.organizationId);
  }
  if (query.search && typeof query.search === 'string') {
    const escaped = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { description: { $regex: escaped, $options: 'i' } },
      { referenceId: { $regex: escaped, $options: 'i' } },
      { idempotencyKey: { $regex: escaped, $options: 'i' } },
    ];
  }

  const [items, total, summaryAgg] = await Promise.all([
    WalletTransaction.find(filter)
      .populate('organizationId', 'name slug')
      .populate('createdBy', 'name email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    WalletTransaction.countDocuments(filter),
    WalletTransaction.aggregate([
      { $match: filter },
      { $group: { _id: { type: '$type', category: '$category' }, total: { $sum: '$amount' } } },
    ]),
  ]);

  let totalCredits = 0;
  let totalDebits = 0;
  let totalAdminAdjustments = 0;
  for (const row of summaryAgg) {
    if (row._id.type === 'credit') totalCredits += row.total;
    if (row._id.type === 'debit') totalDebits += row.total;
    if (row._id.category === 'admin_adjustment') totalAdminAdjustments += row.total;
  }

  return {
    items,
    summary: {
      totalCredits: Math.round(totalCredits * 100) / 100,
      totalDebits: Math.round(totalDebits * 100) / 100,
      netFlow: Math.round((totalCredits - totalDebits) * 100) / 100,
      totalAdminAdjustments: Math.round(totalAdminAdjustments * 100) / 100,
    },
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export async function adjustOrganizationWalletAdmin(
  auth: AuthContext,
  input: { organizationId: string; type: 'credit' | 'debit'; amount: number; reason: string },
  req?: Request,
) {
  const key = `admin-adj:${input.organizationId}:${Date.now()}`;
  const result = await postWalletLedger({
    organizationId: input.organizationId,
    type: input.type,
    category: 'admin_adjustment',
    amount: input.amount,
    idempotencyKey: key,
    referenceType: 'admin_adjustment',
    referenceId: auth.email,
    description: `Admin ${input.type.toUpperCase()}: ${input.reason}`,
    createdBy: auth.userId,
    metadata: { adminEmail: auth.email, reason: input.reason },
  });

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: input.organizationId,
    action: `admin.wallet.${input.type}`,
    resource: 'wallet_transaction',
    resourceId: String(result.transaction._id),
    outcome: 'success',
    req,
    metadata: { amount: input.amount, reason: input.reason, balanceAfter: result.balanceAfter },
  });

  return result;
}

export async function listRateCardsAdmin() {
  await ensureDefaultRateCards();
  const [cards, agg] = await Promise.all([
    CourierRateCard.find().sort({ base500g: 1 }).lean(),
    CourierBarcode.aggregate([
      {
        $group: {
          _id: {
            courierCategory: '$courierCategory',
            courierCode: '$courierCode',
            status: '$status',
          },
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  return cards.map((card) => {
    const cat = card.courierCategory || (card.mode === 'air' ? 'by_air' : 'by_road');
    let available = 0;
    let assigned = 0;
    let voidCount = 0;
    for (const row of agg) {
      const sameCategory = row._id.courierCategory === cat;
      const matchesPool = row._id.courierCode === card.courierCode || row._id.courierCode === '';
      if (sameCategory && matchesPool) {
        if (row._id.status === 'available') available += row.count;
        if (row._id.status === 'assigned') assigned += row.count;
        if (row._id.status === 'void') voidCount += row.count;
      }
    }
    return {
      ...card,
      courierCategory: cat,
      availableShipmentTypes:
        Array.isArray(card.availableShipmentTypes) && card.availableShipmentTypes.length > 0
          ? card.availableShipmentTypes
          : ['document', '1_5_kg', '1_kg'],
      useBarcodeInventory: card.useBarcodeInventory !== false,
      barcodeStats: {
        available,
        assigned,
        void: voidCount,
        total: available + assigned + voidCount,
      },
    };
  });
}

export async function upsertRateCardAdmin(
  auth: AuthContext,
  input: {
    courierCode: string;
    courierName: string;
    serviceName: string;
    mode: 'air' | 'surface';
    courierCategory?: CourierCategory;
    availableShipmentTypes?: ShipmentType[];
    useBarcodeInventory?: boolean;
    awbPrefix: string;
    base500g: number;
    extra500g: number;
    codPercent: number;
    codMin: number;
    platformMarkupPercent: number;
    speedBonusDays: number;
    rating: number;
    features: string[];
    isActive: boolean;
  },
  req?: Request,
) {
  const card = await CourierRateCard.findOneAndUpdate(
    { courierCode: input.courierCode.toLowerCase().trim() },
    { $set: { ...input, courierCode: input.courierCode.toLowerCase().trim(), updatedBy: auth.userId } },
    { upsert: true, new: true, runValidators: true },
  ).lean();

  // Bust cached rate quotes immediately so new rates apply live!
  await cacheStore.delByPrefix('rates:');

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: auth.organizationId,
    action: 'admin.rate_card.upsert',
    resource: 'courier_rate_card',
    resourceId: String(card?._id ?? input.courierCode),
    outcome: 'success',
    req,
    metadata: {
      courierCode: input.courierCode,
      base500g: input.base500g,
      platformMarkupPercent: input.platformMarkupPercent,
      isActive: input.isActive,
    },
  });

  return card;
}

export async function listTicketsAdmin(query: Record<string, unknown>) {
  const filter: Record<string, unknown> = {};
  if (query.status && typeof query.status === 'string') filter.status = query.status;
  if (query.priority && typeof query.priority === 'string') filter.priority = query.priority;
  return SupportTicket.find(filter)
    .populate('organizationId', 'name slug')
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
}

export async function createTicketAdmin(
  auth: AuthContext,
  input: {
    organizationId: string;
    subject: string;
    category: 'delivery_delay' | 'ndr_issue' | 'billing' | 'cod_payout' | 'technical' | 'other';
    priority: 'low' | 'medium' | 'high' | 'urgent';
    awb?: string;
    description: string;
  },
) {
  const org = await Organization.findById(input.organizationId).lean();
  if (!org) throw Errors.notFound('Organization');
  return SupportTicket.create({
    ticketNumber: generateTicketNumber(),
    organizationId: org._id,
    createdByEmail: auth.email,
    subject: input.subject.trim(),
    category: input.category,
    priority: input.priority,
    status: 'open',
    awb: (input.awb || '').toUpperCase().trim(),
    description: input.description.trim(),
  });
}

export async function updateTicketStatusAdmin(
  auth: AuthContext,
  id: string,
  status: 'open' | 'in_progress' | 'resolved' | 'closed',
  resolutionNote: string,
  req?: Request,
) {
  const ticket = await SupportTicket.findByIdAndUpdate(
    id,
    { $set: { status, ...(resolutionNote ? { resolutionNote } : {}) } },
    { new: true },
  ).lean();
  if (!ticket) throw Errors.notFound('Support ticket');

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: String(ticket.organizationId),
    action: 'admin.ticket.update',
    resource: 'support_ticket',
    resourceId: String(ticket._id),
    outcome: 'success',
    req,
    metadata: { ticketNumber: ticket.ticketNumber, status },
  });
  return ticket;
}

export async function listAuditLogsAdmin(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePagination(query, 40);
  const filter: Record<string, unknown> = {};
  if (query.outcome && typeof query.outcome === 'string') filter.outcome = query.outcome;
  if (query.action && typeof query.action === 'string') {
    const escaped = query.action.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.action = { $regex: escaped, $options: 'i' };
  }
  if (query.actorEmail && typeof query.actorEmail === 'string') {
    const escaped = query.actorEmail.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.actorEmail = { $regex: escaped, $options: 'i' };
  }

  const [items, total] = await Promise.all([
    AuditLog.find(filter)
      .populate('organizationId', 'name slug')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);

  return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}
