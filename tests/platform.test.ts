import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.APP_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test';
process.env.SESSION_SECRET = 'test-session-secret-must-be-long-enough-12345';
process.env.OTP_PEPPER = 'test-otp-pepper-must-be-long-enough-12345678';
process.env.OTP_EXPOSE_DEV_CODE = 'true';
process.env.REDIS_ENABLED = 'false';

import { createApp } from '../src/app';
import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { CourierBarcode } from '../src/models/CourierBarcode';

let replSet: MongoMemoryReplSet;
const app = createApp();

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDatabase(replSet.getUri());
});

afterAll(async () => {
  await disconnectDatabase();
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

describe('Speed Express API — Security, Auth, Tenant Isolation & Logistics Flow', () => {
  let orgAToken = '';
  let orgBToken = '';
  let orderAId = '';

  it('responds healthy on /api/v1/health/live and /ready', async () => {
    const live = await request(app).get('/api/v1/health/live');
    expect(live.status).toBe(200);
    expect(live.body.data.status).toBe('ok');

    const ready = await request(app).get('/api/v1/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.data.database).toBe('connected');
  });

  it('registers Org A and Org B atomically via MongoDB transactions', async () => {
    const resA = await request(app).post('/api/v1/auth/register').send({
      name: 'Alice Owner',
      email: 'alice@orga.test',
      phone: '9876500001',
      password: 'Password1A',
      organizationName: 'Org Alpha Logistics',
    });
    expect(resA.status).toBe(201);
    expect(resA.body.success).toBe(true);
    expect(resA.body.data.user.passwordHash).toBeUndefined();
    orgAToken = resA.body.data.sessionToken;

    const resB = await request(app).post('/api/v1/auth/register').send({
      name: 'Bob Owner',
      email: 'bob@orgb.test',
      phone: '9876500002',
      password: 'Password1B',
      organizationName: 'Org Beta Retail',
    });
    expect(resB.status).toBe(201);
    orgBToken = resB.body.data.sessionToken;
  });

  it('enforces multi-tenant isolation: Org B cannot read Org A order', async () => {
    const orderRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        paymentMode: 'prepaid',
        orderValue: 1200,
        customer: {
          name: 'Customer One',
          phone: '9811111111',
          addressLine1: '12 MG Road',
          city: 'Mumbai',
          state: 'Maharashtra',
          pincode: '400001',
        },
        items: [{ name: 'Running Shoes', quantity: 1, unitPrice: 1200 }],
        weightGrams: 500,
        lengthCm: 25,
        breadthCm: 15,
        heightCm: 10,
      });
    expect(orderRes.status).toBe(201);
    orderAId = orderRes.body.data._id;

    // Org B attempts to fetch Org A's order
    const crossRead = await request(app)
      .get(`/api/v1/orders/${orderAId}`)
      .set('Authorization', `Bearer ${orgBToken}`);
    expect(crossRead.status).toBe(404);
  });

  it('enforces wallet idempotency, shipment booking, state machine & public tracking', async () => {
    // Add pickup address for Org A
    const pickupRes = await request(app)
      .post('/api/v1/organizations/pickup-addresses')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        label: 'Main WH',
        contactName: 'Alice',
        phone: '9876500001',
        addressLine1: 'Plot 5, Industrial Park',
        city: 'Mumbai',
        state: 'Maharashtra',
        pincode: '400053',
      });
    expect(pickupRes.status).toBe(201);

    // Recharge wallet twice with same idempotency key — balance must increase ONLY ONCE
    const r1 = await request(app)
      .post('/api/v1/wallet/recharge')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({ amount: 1000, paymentMethod: 'upi', idempotencyKey: 'idem-test-001' });
    const r2 = await request(app)
      .post('/api/v1/wallet/recharge')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({ amount: 1000, paymentMethod: 'upi', idempotencyKey: 'idem-test-001' });
    expect(r1.status).toBe(201);
    expect(r2.body.data.duplicate).toBe(true);
    expect(r2.body.data.balanceAfter).toBe(1000);

    // Seed matching barcode inventory for by_air + 1_kg before booking
    await CourierBarcode.create({
      barcode: 'SXA-TEST-000101',
      courierCategory: 'by_air',
      shipmentType: '1_kg',
      status: 'available',
    });

    // Book shipment
    const bookRes = await request(app)
      .post('/api/v1/shipments/book')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        orderId: orderAId,
        courierCode: 'speedx-air',
        courierCategory: 'by_air',
        shipmentType: '1_kg',
      });
    expect(bookRes.status).toBe(201);
    expect(bookRes.body.data.awb).toBe('SXA-TEST-000101');
    expect(bookRes.body.data.barcodeSource).toBe('inventory');
    const awb = bookRes.body.data.awb;
    const shipmentId = bookRes.body.data._id;

    // Illegal jump from 'booked' directly to 'delivered' must fail
    const badJump = await request(app)
      .post(`/api/v1/shipments/${shipmentId}/status`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({ status: 'delivered', location: 'Delhi' });
    expect(badJump.status).toBe(422);

    // Public tracking endpoint returns sanitized tracking info without auth
    const trackRes = await request(app).get(`/api/v1/tracking/${awb}`);
    expect(trackRes.status).toBe(200);
    expect(trackRes.body.data.awb).toBe(awb);
    expect(trackRes.body.data.events.length).toBeGreaterThanOrEqual(1);
  });

  it('revokes opaque session on logout and rejects subsequent requests', async () => {
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${orgBToken}`);
    expect(logoutRes.status).toBe(200);

    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${orgBToken}`);
    expect(meRes.status).toBe(401);
  });
});
