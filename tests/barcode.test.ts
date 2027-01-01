import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import * as XLSX from 'xlsx';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.APP_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/test-barcode';
process.env.SESSION_SECRET = 'test-session-secret-must-be-long-enough-12345';
process.env.OTP_PEPPER = 'test-otp-pepper-must-be-long-enough-12345678';
process.env.REDIS_ENABLED = 'false';

import { createApp } from '../src/app';
import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { User } from '../src/models/User';
import { assignNextBarcodeAtomically } from '../src/services/barcode.service';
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

function makeExcelBuffer(rows: Array<{ Barcode: string; Notes?: string }>): Buffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, 'Barcodes');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

describe('Courier Barcode Management System', () => {
  let adminToken = '';
  let orgId = '';
  let userId = '';

  beforeAll(async () => {
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Barcode Admin',
      email: 'barcode-admin@speedxpress.test',
      phone: '9876599999',
      password: 'Password1A',
      organizationName: 'Speed Express HQ Test',
    });
    adminToken = reg.body.data.sessionToken;
    orgId = reg.body.data.activeOrganization.id;
    userId = reg.body.data.user.id;
    await User.updateOne(
      { _id: userId },
      { $set: { isSuperAdmin: true, accountType: 'super_admin' } },
    );
  });

  it('imports Excel barcodes, blocks in-file and DB duplicates, and rejects invalid formats', async () => {
    const fileBuf = makeExcelBuffer([
      { Barcode: 'SXR-DOC-1001' },
      { Barcode: 'SXR-DOC-1002' },
      { Barcode: 'SXR-DOC-1001' }, // duplicate inside file
      { Barcode: 'bad' },          // too short
      { Barcode: 'SXR-DOC-1003' },
    ]);

    const res = await request(app)
      .post('/api/v1/admin/barcodes/import')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('courierCategory', 'by_road')
      .field('shipmentType', 'document')
      .attach('file', fileBuf, 'road_doc.xlsx');

    expect(res.status).toBe(201);
    expect(res.body.data.importedCount).toBe(3);
    expect(res.body.data.duplicateInFileCount).toBe(1);
    expect(res.body.data.invalidCount).toBe(1);

    // Re-importing same barcode into a DIFFERENT category must still block duplicate!
    const dupBuf = makeExcelBuffer([{ Barcode: 'SXR-DOC-1001' }, { Barcode: 'SXA-15K-2001' }]);
    const res2 = await request(app)
      .post('/api/v1/admin/barcodes/import')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('courierCategory', 'by_air')
      .field('shipmentType', '1_5_kg')
      .attach('file', dupBuf, 'air_15.xlsx');

    expect(res2.status).toBe(201);
    expect(res2.body.data.importedCount).toBe(1);
    expect(res2.body.data.duplicateInDbCount).toBe(1);
  });

  it('strictly isolates barcode assignment by category and shipment type', async () => {
    // Only 3 by_road+document barcodes exist (SXR-DOC-1001..1003), and 1 by_air+1_5_kg (SXA-15K-2001)
    // Requesting premium+1_kg MUST throw BARCODE_OUT_OF_STOCK — never touch other buckets!
    await expect(
      assignNextBarcodeAtomically({
        courierCategory: 'premium',
        shipmentType: '1_kg',
        organizationId: orgId,
        orderId: new mongoose.Types.ObjectId().toString(),
        orderNumber: 'ORD-PREM-1',
        userId,
      }),
    ).rejects.toMatchObject({ code: 'BARCODE_OUT_OF_STOCK' });

    // Requesting by_air+1_5_kg MUST assign SXA-15K-2001 ONLY
    const airClaim = await assignNextBarcodeAtomically({
      courierCategory: 'by_air',
      shipmentType: '1_5_kg',
      organizationId: orgId,
      orderId: new mongoose.Types.ObjectId().toString(),
      orderNumber: 'ORD-AIR-1',
      userId,
    });
    expect(airClaim.barcode).toBe('SXA-15K-2001');
  });

  it('assigns barcodes atomically under concurrency with zero duplicates', async () => {
    const claims = await Promise.all(
      [1, 2, 3].map((i) =>
        assignNextBarcodeAtomically({
          courierCategory: 'by_road',
          shipmentType: 'document',
          organizationId: orgId,
          orderId: new mongoose.Types.ObjectId().toString(),
          orderNumber: `ORD-CONC-${i}`,
          userId,
        }),
      ),
    );
    const assignedCodes = claims.map((c) => c.barcode);
    expect(new Set(assignedCodes).size).toBe(3);
    expect(assignedCodes.sort()).toEqual(['SXR-DOC-1001', 'SXR-DOC-1002', 'SXR-DOC-1003']);

    // 4th attempt must fail because bucket is now empty
    await expect(
      assignNextBarcodeAtomically({
        courierCategory: 'by_road',
        shipmentType: 'document',
        organizationId: orgId,
        orderId: new mongoose.Types.ObjectId().toString(),
        orderNumber: 'ORD-CONC-4',
        userId,
      }),
    ).rejects.toMatchObject({ code: 'BARCODE_OUT_OF_STOCK' });

    // Assigned barcodes cannot be deleted
    const doc = await CourierBarcode.findOne({ barcode: 'SXR-DOC-1001' });
    const delRes = await request(app)
      .delete(`/api/v1/admin/barcodes/${doc!._id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(409);
  });

  it('exports valid .xlsx workbook and summary counts', async () => {
    const summary = await request(app)
      .get('/api/v1/admin/barcodes/summary')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(summary.status).toBe(200);
    expect(summary.body.data.buckets).toHaveLength(9);
    expect(summary.body.data.totals.assigned).toBe(4);
    expect(summary.body.data.totals.available).toBe(0);

    const exportRes = await request(app)
      .get('/api/v1/admin/barcodes/export')
      .set('Authorization', `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(exportRes.status).toBe(200);
    const wb = XLSX.read(exportRes.body, { type: 'buffer' });
    expect(wb.SheetNames).toContain('Barcodes');
    expect(wb.SheetNames).toContain('Summary');
  });

  it('imports Consignment Numbers CSV format with Issue Date & Expiry Date and skips expired barcodes', async () => {
    const csv = [
      'Consignment Numbers,Issue Date,Expiry Date',
      '7D202179889,2026-12-26,',
      '7D202179890,2026-01-01,2026-02-01', // expired!
    ].join('\n');

    const res = await request(app)
      .post('/api/v1/admin/barcodes/import')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('courierCategory', 'premium')
      .field('shipmentType', 'document')
      .attach('file', Buffer.from(csv, 'utf8'), 'consignments.csv');

    expect(res.status).toBe(201);
    expect(res.body.data.importedCount).toBe(2);

    const saved = await CourierBarcode.findOne({ barcode: '7D202179889' }).lean();
    expect(saved?.issueDate).toBeTruthy();

    // Public availability endpoint MUST report exact non-zero non-expired count!
    const availRes = await request(app).get('/api/v1/couriers/barcode-availability');
    expect(availRes.status).toBe(200);
    const premDocBucket = availRes.body.data.items.find(
      (i: { courierCategory: string; shipmentType: string }) =>
        i.courierCategory === 'premium' && i.shipmentType === 'document',
    );
    expect(premDocBucket.available).toBe(1); // Only 7D202179889 (7D202179890 is expired!)

    // Should assign non-expired 7D202179889 and skip expired 7D202179890
    const claim = await assignNextBarcodeAtomically({
      courierCategory: 'premium',
      shipmentType: 'document',
      organizationId: orgId,
      orderId: new mongoose.Types.ObjectId().toString(),
      orderNumber: 'ORD-CN-1',
      userId,
    });
    expect(claim.barcode).toBe('7D202179889');

    await expect(
      assignNextBarcodeAtomically({
        courierCategory: 'premium',
        shipmentType: 'document',
        organizationId: orgId,
        orderId: new mongoose.Types.ObjectId().toString(),
        orderNumber: 'ORD-CN-2',
        userId,
      }),
    ).rejects.toMatchObject({ code: 'BARCODE_OUT_OF_STOCK' });
  });
});
