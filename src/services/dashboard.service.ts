import { Types } from 'mongoose';
import { Order } from '../models/Order';
import { Shipment } from '../models/Shipment';
import { NdrCase } from '../models/NdrCase';
import { Organization } from '../models/Organization';
import { User } from '../models/User';
import { AuditLog } from '../models/AuditLog';
import { WalletTransaction } from '../models/WalletTransaction';
import { cacheStore } from '../config/redis';
import { getQueueStatus } from '../queues/queues';
import { isDatabaseHealthy } from '../config/database';

export async function getSellerDashboard(organizationId: string) {
  const cacheKey = `dash:${organizationId}`;
  const cached = await cacheStore.getJson<Record<string, unknown>>(cacheKey);
  if (cached) return cached;

  const orgObjId = new Types.ObjectId(organizationId);
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
  sevenDaysAgo.setHours(0, 0, 0, 0);

  const [
    org,
    totalOrders,
    readyOrders,
    shipmentStatusCounts,
    openNdrCount,
    recentShipments,
    dailyShipments,
    codPendingAgg,
  ] = await Promise.all([
    Organization.findById(orgObjId).select('walletBalance name plan').lean(),
    Order.countDocuments({ organizationId: orgObjId }),
    Order.countDocuments({ organizationId: orgObjId, status: 'ready_to_ship' }),
    Shipment.aggregate([
      { $match: { organizationId: orgObjId } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    NdrCase.countDocuments({ organizationId: orgObjId, status: { $in: ['open', 'reattempt_requested'] } }),
    Shipment.find({ organizationId: orgObjId }).sort({ createdAt: -1 }).limit(6).lean(),
    Shipment.aggregate([
      { $match: { organizationId: orgObjId, createdAt: { $gte: sevenDaysAgo } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          count: { $sum: 1 },
          spend: { $sum: '$totalCharge' },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Shipment.aggregate([
      {
        $match: {
          organizationId: orgObjId,
          paymentMode: 'cod',
          status: { $in: ['booked', 'pickup_scheduled', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered'] },
        },
      },
      { $group: { _id: null, total: { $sum: '$codAmount' } } },
    ]),
  ]);

  const statusMap = new Map<string, number>();
  let totalShipments = 0;
  for (const row of shipmentStatusCounts) {
    statusMap.set(row._id, row.count);
    totalShipments += row.count;
  }

  const delivered = statusMap.get('delivered') ?? 0;
  const inTransit =
    (statusMap.get('picked_up') ?? 0) +
    (statusMap.get('in_transit') ?? 0) +
    (statusMap.get('out_for_delivery') ?? 0);
  const rto = (statusMap.get('rto_initiated') ?? 0) + (statusMap.get('rto_delivered') ?? 0);

  const deliverySuccessRate =
    delivered + rto > 0 ? Math.round((delivered / (delivered + rto)) * 1000) / 10 : 100;

  // Build continuous 7-day trend
  const dailyMap = new Map(dailyShipments.map((d) => [d._id, d]));
  const trend: Array<{ date: string; label: string; shipments: number; spend: number }> = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const row = dailyMap.get(key);
    trend.push({
      date: key,
      label: d.toLocaleDateString('en-IN', { weekday: 'short' }),
      shipments: row?.count ?? 0,
      spend: Math.round((row?.spend ?? 0) * 100) / 100,
    });
  }

  const payload = {
    kpis: {
      totalOrders,
      readyToShip: readyOrders,
      totalShipments,
      inTransit,
      delivered,
      openNdr: openNdrCount,
      rto,
      walletBalance: org?.walletBalance ?? 0,
      pendingCod: codPendingAgg[0]?.total ?? 0,
      deliverySuccessRate,
    },
    statusBreakdown: Array.from(statusMap.entries()).map(([status, count]) => ({ status, count })),
    trend,
    recentShipments,
    organization: {
      name: org?.name ?? '',
      plan: org?.plan ?? 'starter',
    },
  };

  await cacheStore.setJson(cacheKey, payload, 20);
  return payload;
}

export async function getSuperAdminOverview() {
  const [
    totalOrgs,
    totalUsers,
    totalOrders,
    totalShipments,
    volumeAgg,
    recentOrgs,
    recentAudits,
  ] = await Promise.all([
    Organization.countDocuments(),
    User.countDocuments(),
    Order.countDocuments(),
    Shipment.countDocuments(),
    WalletTransaction.aggregate([
      { $match: { category: 'shipment_charge', status: 'completed' } },
      { $group: { _id: null, gmv: { $sum: '$amount' } } },
    ]),
    Organization.find().sort({ createdAt: -1 }).limit(15).select('name slug plan status walletBalance createdAt').lean(),
    AuditLog.find().sort({ createdAt: -1 }).limit(25).lean(),
  ]);

  return {
    metrics: {
      totalOrganizations: totalOrgs,
      totalUsers,
      totalOrders,
      totalShipments,
      platformShippingRevenue: Math.round((volumeAgg[0]?.gmv ?? 0) * 100) / 100,
    },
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
