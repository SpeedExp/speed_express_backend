import { connectDatabase, disconnectDatabase } from '../config/database';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { hashPassword } from '../common/crypto';
import { User } from '../models/User';
import { Organization } from '../models/Organization';
import { Membership } from '../models/Membership';
import { PickupAddress } from '../models/PickupAddress';
import { Order } from '../models/Order';
import { Shipment } from '../models/Shipment';
import { TrackingEvent } from '../models/TrackingEvent';
import { NdrCase } from '../models/NdrCase';
import { Invoice } from '../models/Invoice';
import { postWalletLedger } from '../services/wallet.service';
import { generateInvoiceNumber } from '../common/normalize';

async function seed() {
  await connectDatabase();
  logger.info('Starting idempotent Speed Express seed...');

  // 1. Super Admin
  let adminUser = await User.findOne({ email: env.SEED_ADMIN_EMAIL });
  if (!adminUser) {
    adminUser = await User.create({
      name: 'Speed Express Admin',
      email: env.SEED_ADMIN_EMAIL,
      phone: '+919999900001',
      passwordHash: await hashPassword(env.SEED_ADMIN_PASSWORD),
      emailVerifiedAt: new Date(),
      phoneVerifiedAt: new Date(),
      status: 'active',
      accountType: 'super_admin',
      adminPermissions: [],
      isSuperAdmin: true,
    });
  } else if (adminUser.accountType !== 'super_admin') {
    adminUser.accountType = 'super_admin';
    adminUser.isSuperAdmin = true;
    await adminUser.save();
  }

  let platformOrg = await Organization.findOne({ slug: 'speed-express-hq' });
  if (!platformOrg) {
    platformOrg = await Organization.create({
      name: 'Speed Express HQ',
      slug: 'speed-express-hq',
      ownerId: adminUser._id,
      plan: 'enterprise',
      status: 'active',
      walletBalance: 0,
      supportEmail: 'speedexpress072@gmail.com',
      supportPhone: '+919999900001',
    });
  }

  await Membership.updateOne(
    { userId: adminUser._id, organizationId: platformOrg._id },
    { $setOnInsert: { role: 'super_admin', status: 'active' } },
    { upsert: true },
  );

  // 2. Demo Seller Workspace
  let sellerUser = await User.findOne({ email: env.SEED_SELLER_EMAIL });
  if (!sellerUser) {
    sellerUser = await User.create({
      name: 'Arjun Mehta',
      email: env.SEED_SELLER_EMAIL,
      phone: '+919876543210',
      passwordHash: await hashPassword(env.SEED_SELLER_PASSWORD),
      emailVerifiedAt: new Date(),
      phoneVerifiedAt: new Date(),
      status: 'active',
      accountType: 'seller',
      adminPermissions: [],
      isSuperAdmin: false,
    });
  }

  let sellerOrg = await Organization.findOne({ slug: 'urbanthread-retail' });
  if (!sellerOrg) {
    sellerOrg = await Organization.create({
      name: 'UrbanThread Retail Pvt Ltd',
      slug: 'urbanthread-retail',
      ownerId: sellerUser._id,
      plan: 'growth',
      status: 'active',
      walletBalance: 0,
      gstin: '27AADCU9603R1ZM',
      supportEmail: 'orders@urbanthread.in',
      supportPhone: '+919876543210',
      website: 'https://urbanthread.in',
    });
  }

  await Membership.updateOne(
    { userId: sellerUser._id, organizationId: sellerOrg._id },
    { $setOnInsert: { role: 'org_owner', status: 'active' } },
    { upsert: true },
  );

  // Seed initial wallet recharge via immutable ledger
  await postWalletLedger({
    organizationId: String(sellerOrg._id),
    type: 'credit',
    category: 'recharge',
    amount: 25000,
    idempotencyKey: 'seed-initial-recharge-urbanthread',
    description: 'Initial promotional wallet credit (Seed)',
    createdBy: String(sellerUser._id),
  });

  await postWalletLedger({
    organizationId: String(sellerOrg._id),
    type: 'credit',
    category: 'cod_remittance',
    amount: 14850,
    idempotencyKey: 'seed-cod-remittance-001',
    description: 'COD Remittance Batch #COD-2026-12',
    createdBy: String(adminUser._id),
  });

  // 3. Pickup Address
  let pickup = await PickupAddress.findOne({ organizationId: sellerOrg._id, isDefault: true });
  if (!pickup) {
    pickup = await PickupAddress.create({
      organizationId: sellerOrg._id,
      label: 'Mumbai Central Hub',
      contactName: 'Rohan Desai',
      phone: '+919820112233',
      email: 'warehouse@urbanthread.in',
      addressLine1: 'Unit 14, Andheri Industrial Estate',
      addressLine2: 'Off Veera Desai Road',
      city: 'Mumbai',
      state: 'Maharashtra',
      pincode: '400053',
      isDefault: true,
    });
  }

  // 4. Sample Orders & Shipments (only if none exist yet for sellerOrg)
  const existingOrders = await Order.countDocuments({ organizationId: sellerOrg._id });
  if (existingOrders === 0) {
    const samples = [
      {
        orderNumber: 'ORD-261227-1001',
        awb: 'SXA904821736',
        courierCode: 'speedx-air',
        courierName: 'Speed Express',
        serviceName: 'SpeedX Air Priority',
        status: 'in_transit' as const,
        paymentMode: 'prepaid' as const,
        orderValue: 2499,
        codAmount: 0,
        customer: {
          name: 'Priya Sharma',
          phone: '+919811223344',
          city: 'New Delhi',
          state: 'Delhi',
          pincode: '110001',
          addressLine1: 'B-42, Connaught Place',
        },
        item: 'Premium Linen Shirt (Size L)',
        charge: 118,
        location: 'Jaipur Air Sort Hub',
        daysAgo: 2,
      },
      {
        orderNumber: 'ORD-261227-1002',
        awb: 'SXS904821737',
        courierCode: 'speedx-surface',
        courierName: 'Speed Express',
        serviceName: 'SpeedX Smart Surface',
        status: 'delivered' as const,
        paymentMode: 'cod' as const,
        orderValue: 1850,
        codAmount: 1850,
        customer: {
          name: 'Karthik Reddy',
          phone: '+919900112233',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560034',
          addressLine1: '27, Koramangala 4th Block',
        },
        item: 'Classic Slim Chinos',
        charge: 94,
        location: 'Bengaluru Koramangala Hub',
        daysAgo: 4,
      },
      {
        orderNumber: 'ORD-261227-1003',
        awb: 'BDX904821738',
        courierCode: 'bluedart-air',
        courierName: 'Blue Dart',
        serviceName: 'Blue Dart Apex Air',
        status: 'out_for_delivery' as const,
        paymentMode: 'prepaid' as const,
        orderValue: 4990,
        codAmount: 0,
        customer: {
          name: 'Sneha Nair',
          phone: '+919845667788',
          city: 'Hyderabad',
          state: 'Telangana',
          pincode: '500081',
          addressLine1: 'Plot 19, HITEC City',
        },
        item: 'Winter Wool Blazer',
        charge: 142,
        location: 'Hyderabad Madhapur Center',
        daysAgo: 1,
      },
      {
        orderNumber: 'ORD-261227-1004',
        awb: 'DLV904821739',
        courierCode: 'delhivery-surface',
        courierName: 'Delhivery',
        serviceName: 'Delhivery Surface',
        status: 'ndr' as const,
        paymentMode: 'cod' as const,
        orderValue: 1299,
        codAmount: 1299,
        customer: {
          name: 'Amit Verma',
          phone: '+919765432109',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
          addressLine1: 'Flat 302, Koregaon Park',
        },
        item: 'Cotton Graphic Tee (Pack of 2)',
        charge: 88,
        location: 'Pune Camp Delivery Center',
        daysAgo: 3,
      },
      {
        orderNumber: 'ORD-261227-1005',
        awb: 'SXA904821740',
        courierCode: 'speedx-air',
        courierName: 'Speed Express',
        serviceName: 'SpeedX Air Priority',
        status: 'delivered' as const,
        paymentMode: 'prepaid' as const,
        orderValue: 3200,
        codAmount: 0,
        customer: {
          name: 'Meera Iyer',
          phone: '+919840123456',
          city: 'Chennai',
          state: 'Tamil Nadu',
          pincode: '600018',
          addressLine1: '18, Alwarpet Main Road',
        },
        item: 'Silk Kurta Set',
        charge: 112,
        location: 'Chennai Teynampet Hub',
        daysAgo: 5,
      },
    ];

    for (const s of samples) {
      const createdAt = new Date(Date.now() - s.daysAgo * 24 * 60 * 60 * 1000);
      const order = await Order.create({
        organizationId: sellerOrg._id,
        orderNumber: s.orderNumber,
        channel: 'manual',
        status: s.status === 'delivered' ? 'delivered' : 'booked',
        paymentMode: s.paymentMode,
        orderValue: s.orderValue,
        codAmount: s.codAmount,
        customer: s.customer,
        pickupAddressId: pickup._id,
        items: [{ name: s.item, sku: `SKU-${s.orderNumber.slice(-4)}`, quantity: 1, unitPrice: s.orderValue }],
        packageDetails: {
          weightGrams: 500,
          lengthCm: 24,
          breadthCm: 18,
          heightCm: 6,
          volumetricWeightGrams: 519,
          chargedWeightGrams: 1000,
        },
        createdBy: sellerUser._id,
        createdAt,
      });

      const shipment = await Shipment.create({
        organizationId: sellerOrg._id,
        orderId: order._id,
        orderNumber: s.orderNumber,
        awb: s.awb,
        courierCode: s.courierCode,
        courierName: s.courierName,
        serviceName: s.serviceName,
        status: s.status,
        paymentMode: s.paymentMode,
        codAmount: s.codAmount,
        shippingCharge: Math.round(s.charge * 0.84 * 100) / 100,
        codCharge: s.paymentMode === 'cod' ? 25 : 0,
        gstAmount: Math.round(s.charge * 0.16 * 100) / 100,
        totalCharge: s.charge,
        chargedWeightGrams: 1000,
        estimatedDeliveryDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
        deliveredAt: s.status === 'delivered' ? new Date() : null,
        pickupSnapshot: {
          label: pickup.label,
          contactName: pickup.contactName,
          phone: pickup.phone,
          addressLine1: pickup.addressLine1,
          city: pickup.city,
          state: pickup.state,
          pincode: pickup.pincode,
        },
        deliverySnapshot: s.customer,
        currentLocation: s.location,
        labelUrl: `/dashboard/shipments/${s.awb}/label`,
        createdBy: sellerUser._id,
        createdAt,
      });

      order.shipmentId = shipment._id;
      await order.save();

      await postWalletLedger({
        organizationId: String(sellerOrg._id),
        type: 'debit',
        category: 'shipment_charge',
        amount: s.charge,
        idempotencyKey: `seed-debit-${s.awb}`,
        referenceType: 'shipment',
        referenceId: s.awb,
        description: `Shipping charge for ${s.orderNumber} (${s.serviceName})`,
        createdBy: String(sellerUser._id),
      });

      const timeline = [
        { status: 'booked', title: 'AWB Generated & Shipment Booked', location: 'Mumbai, Maharashtra', offsetHrs: 48 },
        { status: 'picked_up', title: 'Picked Up from Warehouse', location: 'Mumbai Andheri Hub', offsetHrs: 36 },
        { status: 'in_transit', title: 'In Transit', location: s.location, offsetHrs: 18 },
      ];
      if (s.status === 'out_for_delivery' || s.status === 'delivered') {
        timeline.push({ status: 'out_for_delivery', title: 'Out for Delivery', location: s.location, offsetHrs: 4 });
      }
      if (s.status === 'delivered') {
        timeline.push({ status: 'delivered', title: 'Delivered Successfully', location: s.customer.city, offsetHrs: 1 });
      }
      if (s.status === 'ndr') {
        timeline.push({
          status: 'ndr',
          title: 'Delivery Attempt Failed (NDR)',
          location: s.location,
          offsetHrs: 3,
        });
        await NdrCase.create({
          organizationId: sellerOrg._id,
          shipmentId: shipment._id,
          awb: s.awb,
          reason: 'Customer phone unreachable during delivery slot',
          attempts: 1,
          status: 'open',
        });
      }

      for (const evt of timeline) {
        await TrackingEvent.create({
          organizationId: sellerOrg._id,
          shipmentId: shipment._id,
          awb: s.awb,
          status: evt.status,
          title: evt.title,
          description: `${evt.title} — ${evt.location}`,
          location: evt.location,
          source: 'system',
          eventTime: new Date(Date.now() - evt.offsetHrs * 60 * 60 * 1000),
        });
      }
    }

    // One ready-to-ship unbooked order so the user can test booking immediately
    await Order.create({
      organizationId: sellerOrg._id,
      orderNumber: 'ORD-261227-1006',
      channel: 'shopify',
      status: 'ready_to_ship',
      paymentMode: 'prepaid',
      orderValue: 1599,
      codAmount: 0,
      customer: {
        name: 'Divya Joshi',
        phone: '+919823456789',
        city: 'Ahmedabad',
        state: 'Gujarat',
        pincode: '380009',
        addressLine1: '12, Navrangpura Society',
      },
      pickupAddressId: pickup._id,
      items: [{ name: 'Everyday Canvas Tote', sku: 'SKU-TOTE-01', quantity: 1, unitPrice: 1599 }],
      packageDetails: {
        weightGrams: 400,
        lengthCm: 20,
        breadthCm: 15,
        heightCm: 8,
        volumetricWeightGrams: 480,
        chargedWeightGrams: 500,
      },
      createdBy: sellerUser._id,
    });
  }

  const existingInvoices = await Invoice.countDocuments({ organizationId: sellerOrg._id });
  if (existingInvoices === 0) {
    await Invoice.create({
      organizationId: sellerOrg._id,
      invoiceNumber: generateInvoiceNumber(),
      periodStart: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      periodEnd: new Date(),
      subtotal: 469.49,
      gstAmount: 84.51,
      totalAmount: 554.0,
      shipmentCount: 5,
      status: 'paid',
    });
  }

  logger.info('Seed completed successfully!');
  logger.info({ adminEmail: env.SEED_ADMIN_EMAIL, sellerEmail: env.SEED_SELLER_EMAIL }, 'Demo accounts ready');
  await disconnectDatabase();
}

seed().catch(async (err) => {
  logger.error({ err }, 'Seed failed');
  await disconnectDatabase();
  process.exit(1);
});
