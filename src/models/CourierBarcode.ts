import mongoose, { Schema, type Document } from 'mongoose';

export type CourierCategory = 'by_road' | 'by_air' | 'premium';
export type ShipmentType = 'document' | '1_5_kg' | '1_kg';
export type BarcodeStatus = 'available' | 'assigned' | 'void';

export const COURIER_CATEGORIES: CourierCategory[] = ['by_road', 'by_air', 'premium'];
export const SHIPMENT_TYPES: ShipmentType[] = ['document', '1_5_kg', '1_kg'];

export const CATEGORY_LABELS: Record<CourierCategory, string> = {
  by_road: 'By Road',
  by_air: 'By Air',
  premium: 'Premium',
};

export const SHIPMENT_TYPE_LABELS: Record<ShipmentType, string> = {
  document: 'Document',
  '1_5_kg': '1/5 KG',
  '1_kg': '1 KG',
};

export interface ICourierBarcode extends Document {
  _id: mongoose.Types.ObjectId;
  barcode: string;
  courierCategory: CourierCategory;
  shipmentType: ShipmentType;
  courierCode: string; // Optional specific courier binding; '' = category+type shared pool
  status: BarcodeStatus;
  assignedShipmentId?: mongoose.Types.ObjectId | null;
  assignedOrderId?: mongoose.Types.ObjectId | null;
  assignedOrderNumber?: string;
  assignedOrganizationId?: mongoose.Types.ObjectId | null;
  assignedAt?: Date | null;
  assignedBy?: mongoose.Types.ObjectId | null;
  issueDate?: Date | null;
  expiryDate?: Date | null;
  batchId?: string;
  importedBy?: mongoose.Types.ObjectId | null;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const courierBarcodeSchema = new Schema<ICourierBarcode>(
  {
    barcode: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      minlength: 4,
      maxlength: 40,
    },
    courierCategory: {
      type: String,
      enum: COURIER_CATEGORIES,
      required: true,
      index: true,
    },
    shipmentType: {
      type: String,
      enum: SHIPMENT_TYPES,
      required: true,
      index: true,
    },
    courierCode: {
      type: String,
      default: '',
      lowercase: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ['available', 'assigned', 'void'],
      default: 'available',
      index: true,
    },
    assignedShipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', default: null },
    assignedOrderId: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
    assignedOrderNumber: { type: String, default: '' },
    assignedOrganizationId: { type: Schema.Types.ObjectId, ref: 'Organization', default: null },
    assignedAt: { type: Date, default: null },
    assignedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    issueDate: { type: Date, default: null },
    expiryDate: { type: Date, default: null, index: true },
    batchId: { type: String, default: '', index: true },
    importedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    notes: { type: String, default: '', maxlength: 300 },
  },
  {
    timestamps: true,
    collection: 'courier_barcodes',
  },
);

// Compound indexes for blazing-fast, strictly isolated FIFO atomic assignment
courierBarcodeSchema.index({ courierCategory: 1, shipmentType: 1, status: 1, createdAt: 1 });
courierBarcodeSchema.index({ courierCategory: 1, shipmentType: 1, courierCode: 1, status: 1, createdAt: 1 });

export const CourierBarcode = mongoose.model<ICourierBarcode>(
  'CourierBarcode',
  courierBarcodeSchema,
);
