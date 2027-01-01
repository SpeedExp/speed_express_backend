import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { requireAdminPermission, requireAuth } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { sendSuccess } from '../common/response';
import { Errors } from '../common/errors';
import {
  buildBarcodesExportWorkbook,
  buildImportTemplateWorkbook,
  deleteBarcodeAdmin,
  getBarcodeInventorySummary,
  importBarcodes,
  listBarcodesAdmin,
  parseBarcodesFromExcelBuffer,
  updateBarcodeStatusAdmin,
} from '../services/barcode.service';
import type { CourierCategory, ShipmentType } from '../models/CourierBarcode';

export const barcodeRouter = Router();
barcodeRouter.use(requireAuth, requireAdminPermission('admin:barcodes'));

const ALLOWED_EXT = /\.(xlsx|xls|csv)$/i;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB max
  fileFilter(_req, file, cb) {
    if (!ALLOWED_EXT.test(file.originalname)) {
      return cb(Errors.badRequest('Only Excel (.xlsx, .xls) or CSV (.csv) files are allowed', undefined, 'INVALID_FILE_TYPE'));
    }
    cb(null, true);
  },
});

barcodeRouter.get('/summary', async (req, res, next) => {
  try {
    const courierCode = typeof req.query.courierCode === 'string' ? req.query.courierCode : undefined;
    const summary = await getBarcodeInventorySummary(courierCode);
    sendSuccess(res, summary);
  } catch (err) {
    next(err);
  }
});

barcodeRouter.get('/template', (_req, res) => {
  const buf = buildImportTemplateWorkbook();
  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader('Content-Disposition', 'attachment; filename="speed-express-barcode-template.xlsx"');
  res.send(buf);
});

barcodeRouter.get('/export', async (req, res, next) => {
  try {
    const buf = await buildBarcodesExportWorkbook(req.query as Record<string, unknown>);
    const datePart = new Date().toISOString().slice(0, 10);
    const cat = typeof req.query.courierCategory === 'string' ? `-${req.query.courierCategory}` : '';
    const type = typeof req.query.shipmentType === 'string' ? `-${req.query.shipmentType}` : '';
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="speed-express-barcodes${cat}${type}-${datePart}.xlsx"`,
    );
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

barcodeRouter.get('/', async (req, res, next) => {
  try {
    const result = await listBarcodesAdmin(req.query as Record<string, unknown>);
    sendSuccess(res, result.items, 200, result.meta);
  } catch (err) {
    next(err);
  }
});

const importMetaSchema = z.object({
  courierCategory: z.enum(['by_road', 'by_air', 'premium']),
  shipmentType: z.enum(['document', '1_5_kg', '1_kg']),
  courierCode: z.string().max(60).optional().default(''),
  notes: z.string().max(300).optional().default(''),
});

barcodeRouter.post('/import', upload.single('file'), async (req, res, next) => {
  try {
    const parsedMeta = importMetaSchema.safeParse(req.body);
    if (!parsedMeta.success) {
      throw Errors.validation(
        parsedMeta.error.errors.map((e) => ({ field: e.path.join('.'), message: e.message })),
        'Select a valid Courier Category and Shipment Type',
      );
    }

    if (!req.file) {
      throw Errors.badRequest('Please attach an Excel (.xlsx, .xls) or CSV (.csv) file.');
    }

    const entries = parseBarcodesFromExcelBuffer(req.file.buffer);
    const report = await importBarcodes(
      req.auth!,
      {
        courierCategory: parsedMeta.data.courierCategory as CourierCategory,
        shipmentType: parsedMeta.data.shipmentType as ShipmentType,
        courierCode: parsedMeta.data.courierCode,
        notes: parsedMeta.data.notes,
        entries,
      },
      req,
    );

    sendSuccess(res, report, 201);
  } catch (err) {
    next(err);
  }
});

// Optional JSON bulk import (handy for automated scripts & direct paste)
const manualImportSchema = importMetaSchema.extend({
  barcodes: z.array(z.string().min(1)).min(1).max(5000),
});

barcodeRouter.post('/import-manual', validate({ body: manualImportSchema }), async (req, res, next) => {
  try {
    const entries = req.body.barcodes.map((raw: string, idx: number) => ({
      rowNumber: idx + 1,
      raw,
    }));
    const report = await importBarcodes(
      req.auth!,
      {
        courierCategory: req.body.courierCategory,
        shipmentType: req.body.shipmentType,
        courierCode: req.body.courierCode,
        notes: req.body.notes,
        entries,
      },
      req,
    );
    sendSuccess(res, report, 201);
  } catch (err) {
    next(err);
  }
});

barcodeRouter.patch(
  '/:id/status',
  validate({ body: z.object({ status: z.enum(['available', 'void']) }) }),
  async (req, res, next) => {
    try {
      const updated = await updateBarcodeStatusAdmin(
        req.auth!,
        String(req.params.id),
        req.body.status,
        req,
      );
      sendSuccess(res, updated);
    } catch (err) {
      next(err);
    }
  },
);

barcodeRouter.delete('/:id', async (req, res, next) => {
  try {
    await deleteBarcodeAdmin(req.auth!, String(req.params.id), req);
    sendSuccess(res, { deleted: true });
  } catch (err) {
    next(err);
  }
});
