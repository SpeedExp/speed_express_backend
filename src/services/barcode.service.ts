import crypto from 'crypto';
import type { Request } from 'express';
import mongoose from 'mongoose';
import * as XLSX from 'xlsx';
import { Errors } from '../common/errors';
import { parsePagination } from '../common/normalize';
import type { AuthContext } from '../common/types';
import {
  CATEGORY_LABELS,
  COURIER_CATEGORIES,
  CourierBarcode,
  SHIPMENT_TYPE_LABELS,
  SHIPMENT_TYPES,
  type CourierCategory,
  type ICourierBarcode,
  type ShipmentType,
} from '../models/CourierBarcode';
import { recordAudit } from './audit.service';

const BARCODE_FORMAT_RE = /^[A-Z0-9][A-Z0-9\-_]{3,39}$/;

export function normalizeBarcode(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function isValidBarcodeFormat(barcode: string): boolean {
  return BARCODE_FORMAT_RE.test(barcode);
}

export interface BarcodeSummaryBucket {
  courierCategory: CourierCategory;
  categoryLabel: string;
  shipmentType: ShipmentType;
  shipmentTypeLabel: string;
  total: number;
  available: number;
  assigned: number;
  void: number;
  remaining: number;
  lowStock: boolean;
}

export async function getBarcodeInventorySummary(courierCode?: string): Promise<{
  buckets: BarcodeSummaryBucket[];
  totals: { total: number; available: number; assigned: number; void: number; remaining: number };
}> {
  const match: Record<string, unknown> = {};
  if (courierCode) {
    match.courierCode = courierCode.toLowerCase().trim();
  }

  const agg = await CourierBarcode.aggregate([
    { $match: match },
    {
      $group: {
        _id: {
          courierCategory: '$courierCategory',
          shipmentType: '$shipmentType',
          status: '$status',
        },
        count: { $sum: 1 },
      },
    },
  ]);

  const counts = new Map<string, number>();
  for (const row of agg) {
    const key = `${row._id.courierCategory}:${row._id.shipmentType}:${row._id.status}`;
    counts.set(key, row.count);
  }

  const buckets: BarcodeSummaryBucket[] = [];
  const totals = { total: 0, available: 0, assigned: 0, void: 0, remaining: 0 };

  for (const cat of COURIER_CATEGORIES) {
    for (const type of SHIPMENT_TYPES) {
      const available = counts.get(`${cat}:${type}:available`) ?? 0;
      const assigned = counts.get(`${cat}:${type}:assigned`) ?? 0;
      const voidCount = counts.get(`${cat}:${type}:void`) ?? 0;
      const total = available + assigned + voidCount;
      const remaining = available;

      buckets.push({
        courierCategory: cat,
        categoryLabel: CATEGORY_LABELS[cat],
        shipmentType: type,
        shipmentTypeLabel: SHIPMENT_TYPE_LABELS[type],
        total,
        available,
        assigned,
        void: voidCount,
        remaining,
        lowStock: available < 10,
      });

      totals.total += total;
      totals.available += available;
      totals.assigned += assigned;
      totals.void += voidCount;
      totals.remaining += remaining;
    }
  }

  return { buckets, totals };
}

export async function getPublicBarcodeAvailability() {
  const now = new Date();
  const agg = await CourierBarcode.aggregate([
    {
      $match: {
        status: 'available',
        $or: [{ expiryDate: null }, { expiryDate: { $exists: false } }, { expiryDate: { $gt: now } }],
      },
    },
    {
      $group: {
        _id: {
          courierCategory: '$courierCategory',
          shipmentType: '$shipmentType',
          courierCode: '$courierCode',
        },
        count: { $sum: 1 },
      },
    },
  ]);

  const totalsMap: Record<string, number> = {};
  const sharedMap: Record<string, number> = {};
  const byCourierMap: Record<string, Record<string, number>> = {};

  for (const cat of COURIER_CATEGORIES) {
    for (const type of SHIPMENT_TYPES) {
      const key = `${cat}:${type}`;
      totalsMap[key] = 0;
      sharedMap[key] = 0;
      byCourierMap[key] = {};
    }
  }

  for (const row of agg) {
    const key = `${row._id.courierCategory}:${row._id.shipmentType}`;
    const code = String(row._id.courierCode || '').toLowerCase();
    const cnt = Number(row.count ?? 0);
    totalsMap[key] = (totalsMap[key] ?? 0) + cnt;
    if (!code) {
      sharedMap[key] = (sharedMap[key] ?? 0) + cnt;
    } else {
      if (!byCourierMap[key]) byCourierMap[key] = {};
      byCourierMap[key][code] = (byCourierMap[key][code] ?? 0) + cnt;
    }
  }

  return COURIER_CATEGORIES.flatMap((cat) =>
    SHIPMENT_TYPES.map((type) => {
      const key = `${cat}:${type}`;
      return {
        courierCategory: cat,
        categoryLabel: CATEGORY_LABELS[cat],
        shipmentType: type,
        shipmentTypeLabel: SHIPMENT_TYPE_LABELS[type],
        available: totalsMap[key] ?? 0,
        sharedAvailable: sharedMap[key] ?? 0,
        byCourier: byCourierMap[key] ?? {},
      };
    }),
  );
}

export async function listBarcodesAdmin(query: Record<string, unknown>) {
  const { page, limit, skip } = parsePagination(query, 30, 200);
  const filter: Record<string, unknown> = {};

  if (query.courierCategory && COURIER_CATEGORIES.includes(query.courierCategory as CourierCategory)) {
    filter.courierCategory = query.courierCategory;
  }
  if (query.shipmentType && SHIPMENT_TYPES.includes(query.shipmentType as ShipmentType)) {
    filter.shipmentType = query.shipmentType;
  }
  if (query.status && ['available', 'assigned', 'void'].includes(String(query.status))) {
    filter.status = query.status;
  }
  if (query.courierCode && typeof query.courierCode === 'string' && query.courierCode.trim()) {
    filter.courierCode = query.courierCode.trim().toLowerCase();
  }
  if (query.batchId && typeof query.batchId === 'string' && query.batchId.trim()) {
    filter.batchId = query.batchId.trim();
  }
  if (query.search && typeof query.search === 'string' && query.search.trim()) {
    const escaped = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { barcode: { $regex: escaped, $options: 'i' } },
      { assignedOrderNumber: { $regex: escaped, $options: 'i' } },
      { batchId: { $regex: escaped, $options: 'i' } },
    ];
  }

  const [items, total] = await Promise.all([
    CourierBarcode.find(filter)
      .populate('assignedOrganizationId', 'name slug')
      .populate('importedBy', 'name email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    CourierBarcode.countDocuments(filter),
  ]);

  return {
    items,
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

export interface ParsedBarcodeEntry {
  rowNumber: number;
  raw: string;
  issueDate?: Date | null;
  expiryDate?: Date | null;
}

function parseExcelDate(val: unknown): Date | null {
  if (val === null || val === undefined || val === '') return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val;
  if (typeof val === 'number' && Number.isFinite(val)) {
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed) {
      return new Date(Date.UTC(parsed.y, parsed.m - 1, parsed.d));
    }
  }
  const str = String(val).trim();
  if (!str) return null;
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Extracts candidate barcode / consignment number strings from an uploaded Excel (.xlsx/.xls/.csv) buffer.
 * Supports headers named Consignment Numbers / Consignment Number / CN / Barcode / AWB / Tracking Number,
 * and automatically reads optional Issue Date and Expiry Date columns.
 */
export function parseBarcodesFromExcelBuffer(buffer: Buffer): ParsedBarcodeEntry[] {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', raw: false, cellDates: true });
  } catch {
    throw Errors.badRequest('Unable to read Excel file. Please upload a valid .xlsx, .xls, or .csv file.');
  }

  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    throw Errors.badRequest('The uploaded Excel file contains no sheets.');
  }

  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
  if (rows.length === 0) {
    throw Errors.badRequest('The uploaded Excel sheet is empty.');
  }

  const headerRow = (rows[0] ?? []).map((cell) =>
    String(cell ?? '')
      .trim()
      .toLowerCase()
      .replace(/[\s\-_]+/g, ''),
  );

  const recognizedHeaders = new Set([
    'consignmentnumbers',
    'consignmentnumber',
    'consignmentno',
    'consignment',
    'cn',
    'cnno',
    'cnnumber',
    'barcode',
    'barcodenumber',
    'barcodes',
    'awb',
    'awbnumber',
    'awbno',
    'tracking',
    'trackingnumber',
    'trackingno',
    'code',
    'number',
  ]);

  let colIdx = headerRow.findIndex((h) => recognizedHeaders.has(h));
  const issueDateIdx = headerRow.findIndex((h) => h === 'issuedate' || h === 'issued');
  const expiryDateIdx = headerRow.findIndex((h) => h === 'expirydate' || h === 'expiry' || h === 'expiresat' || h === 'validtill');
  let startRow = 1;

  if (colIdx === -1) {
    const firstVal = normalizeBarcode(rows[0]?.[0]);
    colIdx = 0;
    startRow =
      isValidBarcodeFormat(firstVal) &&
      !firstVal.includes('BARCODE') &&
      !firstVal.includes('CONSIGNMENT')
        ? 0
        : 1;
  }

  const extracted: ParsedBarcodeEntry[] = [];
  for (let i = startRow; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const cell = row[colIdx];
    const trimmed = String(cell ?? '').trim();
    if (!trimmed) continue;
    extracted.push({
      rowNumber: i + 1,
      raw: trimmed,
      issueDate: issueDateIdx >= 0 ? parseExcelDate(row[issueDateIdx]) : null,
      expiryDate: expiryDateIdx >= 0 ? parseExcelDate(row[expiryDateIdx]) : null,
    });
  }

  if (extracted.length === 0) {
    throw Errors.badRequest('No consignment/barcode numbers found in the uploaded Excel file.');
  }

  return extracted;
}

export interface BarcodeImportReport {
  batchId: string;
  courierCategory: CourierCategory;
  shipmentType: ShipmentType;
  courierCode: string;
  totalRows: number;
  importedCount: number;
  duplicateInFileCount: number;
  duplicateInDbCount: number;
  invalidCount: number;
  errors: Array<{ rowNumber: number; value: string; reason: string }>;
}

export async function importBarcodes(
  auth: AuthContext,
  params: {
    courierCategory: CourierCategory;
    shipmentType: ShipmentType;
    courierCode?: string;
    notes?: string;
    entries: ParsedBarcodeEntry[];
  },
  req?: Request,
): Promise<BarcodeImportReport> {
  if (params.entries.length > 20_000) {
    throw Errors.badRequest('Maximum 20,000 barcodes can be imported per upload.');
  }

  const batchId = `IMP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(1000, 9999)}`;
  const courierCode = (params.courierCode || '').trim().toLowerCase();

  const seenInFile = new Set<string>();
  const validCandidates: Array<{
    rowNumber: number;
    barcode: string;
    issueDate: Date | null;
    expiryDate: Date | null;
  }> = [];
  const errors: Array<{ rowNumber: number; value: string; reason: string }> = [];

  let duplicateInFileCount = 0;
  let invalidCount = 0;

  for (const entry of params.entries) {
    const normalized = normalizeBarcode(entry.raw);
    if (!isValidBarcodeFormat(normalized)) {
      invalidCount++;
      if (errors.length < 100) {
        errors.push({
          rowNumber: entry.rowNumber,
          value: entry.raw,
          reason: 'Invalid format (use 4–40 letters, numbers, hyphens, or underscores)',
        });
      }
      continue;
    }

    if (seenInFile.has(normalized)) {
      duplicateInFileCount++;
      if (errors.length < 100) {
        errors.push({
          rowNumber: entry.rowNumber,
          value: normalized,
          reason: 'Duplicate barcode inside uploaded file',
        });
      }
      continue;
    }

    seenInFile.add(normalized);
    validCandidates.push({
      rowNumber: entry.rowNumber,
      barcode: normalized,
      issueDate: entry.issueDate ?? null,
      expiryDate: entry.expiryDate ?? null,
    });
  }

  // Check existing barcodes in DB (across ALL categories & types — barcodes are globally unique!)
  const existingDocs = await CourierBarcode.find({
    barcode: { $in: validCandidates.map((c) => c.barcode) },
  })
    .select('barcode courierCategory shipmentType status')
    .lean();

  const existingMap = new Map(existingDocs.map((d) => [d.barcode, d]));
  const toInsert: Array<{
    barcode: string;
    courierCategory: CourierCategory;
    shipmentType: ShipmentType;
    courierCode: string;
    status: 'available';
    issueDate: Date | null;
    expiryDate: Date | null;
    batchId: string;
    importedBy: string;
    notes: string;
  }> = [];

  let duplicateInDbCount = 0;
  for (const candidate of validCandidates) {
    const existing = existingMap.get(candidate.barcode);
    if (existing) {
      duplicateInDbCount++;
      if (errors.length < 100) {
        errors.push({
          rowNumber: candidate.rowNumber,
          value: candidate.barcode,
          reason: `Already exists in ${CATEGORY_LABELS[existing.courierCategory]} → ${SHIPMENT_TYPE_LABELS[existing.shipmentType]} (${existing.status})`,
        });
      }
      continue;
    }
    toInsert.push({
      barcode: candidate.barcode,
      courierCategory: params.courierCategory,
      shipmentType: params.shipmentType,
      courierCode,
      status: 'available',
      issueDate: candidate.issueDate,
      expiryDate: candidate.expiryDate,
      batchId,
      importedBy: auth.userId,
      notes: (params.notes || '').trim(),
    });
  }

  let importedCount = 0;
  if (toInsert.length > 0) {
    try {
      const inserted = await CourierBarcode.insertMany(toInsert, { ordered: false });
      importedCount = inserted.length;
    } catch (err: unknown) {
      // Handle rare concurrent race duplicate key errors cleanly
      if (typeof err === 'object' && err !== null && 'insertedDocs' in err) {
        importedCount = (err as { insertedDocs?: unknown[] }).insertedDocs?.length ?? 0;
        duplicateInDbCount += toInsert.length - importedCount;
      } else {
        throw err;
      }
    }
  }

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: auth.organizationId,
    action: 'admin.barcode.import',
    resource: 'courier_barcode',
    resourceId: batchId,
    outcome: 'success',
    req,
    metadata: {
      courierCategory: params.courierCategory,
      shipmentType: params.shipmentType,
      courierCode,
      totalRows: params.entries.length,
      importedCount,
      duplicateInFileCount,
      duplicateInDbCount,
      invalidCount,
    },
  });

  return {
    batchId,
    courierCategory: params.courierCategory,
    shipmentType: params.shipmentType,
    courierCode,
    totalRows: params.entries.length,
    importedCount,
    duplicateInFileCount,
    duplicateInDbCount,
    invalidCount,
    errors,
  };
}

/**
 * Atomically claims the oldest available barcode matching the EXACT category + shipmentType.
 * NEVER falls back to another category or shipment type.
 * Safe under high concurrency via MongoDB atomic findOneAndUpdate.
 */
export async function assignNextBarcodeAtomically(params: {
  courierCategory: CourierCategory;
  shipmentType: ShipmentType;
  courierCode?: string;
  organizationId: string;
  orderId: string;
  orderNumber: string;
  userId: string;
  session?: mongoose.ClientSession;
}): Promise<ICourierBarcode> {
  const now = new Date();
  const filterBase = {
    courierCategory: params.courierCategory,
    shipmentType: params.shipmentType,
    status: 'available' as const,
    $or: [{ expiryDate: null }, { expiryDate: { $exists: false } }, { expiryDate: { $gt: now } }],
  };

  const update = {
    $set: {
      status: 'assigned' as const,
      assignedOrganizationId: params.organizationId,
      assignedOrderId: params.orderId,
      assignedOrderNumber: params.orderNumber,
      assignedAt: new Date(),
      assignedBy: params.userId,
    },
  };

  const options = {
    new: true,
    sort: { createdAt: 1 as const, _id: 1 as const },
    ...(params.session ? { session: params.session } : {}),
  };

  let claimed: ICourierBarcode | null = null;

  // 1) Prefer courier-specific pool for exact category + shipmentType
  if (params.courierCode) {
    claimed = await CourierBarcode.findOneAndUpdate(
      { ...filterBase, courierCode: params.courierCode.toLowerCase().trim() },
      update,
      options,
    );
  }

  // 2) Otherwise claim from shared pool for the EXACT SAME category + shipmentType
  if (!claimed) {
    claimed = await CourierBarcode.findOneAndUpdate(
      { ...filterBase, courierCode: '' },
      update,
      options,
    );
  }

  if (!claimed) {
    throw Errors.conflict(
      `No barcode available for ${CATEGORY_LABELS[params.courierCategory]} → ${SHIPMENT_TYPE_LABELS[params.shipmentType]}. Please ask admin to import barcodes.`,
      'BARCODE_OUT_OF_STOCK',
    );
  }

  return claimed;
}

export async function linkBarcodeToShipment(barcodeId: mongoose.Types.ObjectId, shipmentId: mongoose.Types.ObjectId) {
  await CourierBarcode.updateOne({ _id: barcodeId }, { $set: { assignedShipmentId: shipmentId } });
}

/**
 * Releases a claimed barcode ONLY if shipment creation/wallet debit failed before finalization.
 */
export async function releaseClaimedBarcode(barcodeId: mongoose.Types.ObjectId) {
  await CourierBarcode.updateOne(
    { _id: barcodeId, status: 'assigned', assignedShipmentId: null },
    {
      $set: {
        status: 'available',
        assignedOrganizationId: null,
        assignedOrderId: null,
        assignedOrderNumber: '',
        assignedAt: null,
        assignedBy: null,
      },
    },
  );
}

export async function updateBarcodeStatusAdmin(
  auth: AuthContext,
  id: string,
  nextStatus: 'available' | 'void',
  req?: Request,
) {
  const existing = await CourierBarcode.findById(id);
  if (!existing) throw Errors.notFound('Barcode');
  if (existing.status === 'assigned') {
    throw Errors.conflict('Cannot modify a barcode that is already assigned to a shipment.');
  }

  existing.status = nextStatus;
  await existing.save();

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: auth.organizationId,
    action: `admin.barcode.${nextStatus}`,
    resource: 'courier_barcode',
    resourceId: String(existing._id),
    outcome: 'success',
    req,
    metadata: { barcode: existing.barcode },
  });

  return existing.toObject();
}

export async function deleteBarcodeAdmin(auth: AuthContext, id: string, req?: Request) {
  const existing = await CourierBarcode.findById(id);
  if (!existing) throw Errors.notFound('Barcode');
  if (existing.status === 'assigned') {
    throw Errors.conflict('Cannot delete a barcode that has already been assigned to a shipment.');
  }

  await existing.deleteOne();

  await recordAudit({
    actorId: auth.userId,
    actorEmail: auth.email,
    organizationId: auth.organizationId,
    action: 'admin.barcode.delete',
    resource: 'courier_barcode',
    resourceId: id,
    outcome: 'success',
    req,
    metadata: { barcode: existing.barcode },
  });
}

export async function buildBarcodesExportWorkbook(query: Record<string, unknown>): Promise<Buffer> {
  const filter: Record<string, unknown> = {};
  if (query.courierCategory && COURIER_CATEGORIES.includes(query.courierCategory as CourierCategory)) {
    filter.courierCategory = query.courierCategory;
  }
  if (query.shipmentType && SHIPMENT_TYPES.includes(query.shipmentType as ShipmentType)) {
    filter.shipmentType = query.shipmentType;
  }
  if (query.status && ['available', 'assigned', 'void'].includes(String(query.status))) {
    filter.status = query.status;
  }
  if (query.courierCode && typeof query.courierCode === 'string' && query.courierCode.trim()) {
    filter.courierCode = query.courierCode.trim().toLowerCase();
  }

  const [rows, summary] = await Promise.all([
    CourierBarcode.find(filter)
      .populate('assignedOrganizationId', 'name')
      .sort({ courierCategory: 1, shipmentType: 1, createdAt: 1 })
      .limit(50_000)
      .lean(),
    getBarcodeInventorySummary(
      typeof query.courierCode === 'string' ? query.courierCode : undefined,
    ),
  ]);

  const dataSheetRows = rows.map((r) => {
    const org = r.assignedOrganizationId as unknown as { name?: string } | null;
    return {
      'Consignment Numbers': r.barcode,
      'Issue Date': r.issueDate ? new Date(r.issueDate).toISOString().slice(0, 10) : '',
      'Expiry Date': r.expiryDate ? new Date(r.expiryDate).toISOString().slice(0, 10) : '',
      'Courier Category': CATEGORY_LABELS[r.courierCategory],
      'Shipment Type': SHIPMENT_TYPE_LABELS[r.shipmentType],
      'Courier Code': r.courierCode || 'Shared Pool',
      Status: r.status.toUpperCase(),
      'Assigned Order': r.assignedOrderNumber || '',
      'Assigned Business': org?.name || '',
      'Assigned At': r.assignedAt ? new Date(r.assignedAt).toISOString() : '',
      'Import Batch': r.batchId || '',
      Notes: r.notes || '',
    };
  });

  const summarySheetRows = summary.buckets.map((b) => ({
    Category: b.categoryLabel,
    'Shipment Type': b.shipmentTypeLabel,
    Total: b.total,
    Available: b.available,
    Used: b.assigned,
    Void: b.void,
    Remaining: b.remaining,
    'Low Stock (<10)': b.lowStock ? 'YES' : 'NO',
  }));

  const wb = XLSX.utils.book_new();
  const wsData = XLSX.utils.json_to_sheet(
    dataSheetRows.length > 0
      ? dataSheetRows
      : [{ 'Consignment Numbers': '', 'Issue Date': '', 'Expiry Date': '', 'Courier Category': '', 'Shipment Type': '', Status: '' }],
  );
  wsData['!cols'] = [
    { wch: 22 },
    { wch: 14 },
    { wch: 14 },
    { wch: 16 },
    { wch: 14 },
    { wch: 18 },
    { wch: 12 },
    { wch: 18 },
    { wch: 24 },
    { wch: 22 },
    { wch: 18 },
    { wch: 24 },
  ];
  XLSX.utils.book_append_sheet(wb, wsData, 'Barcodes');

  const wsSummary = XLSX.utils.json_to_sheet(summarySheetRows);
  wsSummary['!cols'] = [
    { wch: 14 },
    { wch: 14 },
    { wch: 10 },
    { wch: 12 },
    { wch: 10 },
    { wch: 10 },
    { wch: 12 },
    { wch: 16 },
  ];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export function buildImportTemplateWorkbook(): Buffer {
  const sampleRows = [
    { 'Consignment Numbers': '7D202179889', 'Issue Date': '2026-12-26', 'Expiry Date': '' },
    { 'Consignment Numbers': '7D202179890', 'Issue Date': '2026-12-26', 'Expiry Date': '' },
    { 'Consignment Numbers': '7D202179891', 'Issue Date': '2026-12-26', 'Expiry Date': '2027-06-30' },
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(sampleRows);
  ws['!cols'] = [{ wch: 24 }, { wch: 16 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Consignments');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
