import mongoose, { Schema, type Document } from 'mongoose';
import type { CourierCategory, ShipmentType } from './CourierBarcode';

export type ShipmentStatus =
  | 'pending'
  | 'ready_to_ship'
  | 'booked'
  | 'pickup_scheduled'
  | 'picked_up'
  | 'in_transit'
  | 'out_for_delivery'
  | 'delivered'
  | 'ndr'
  | 'rto_initiated'
  | 'rto_delivered'
  | 'cancelled';

export interface IShipment extends Document {
  _id: mongoose.Types.ObjectId;
  organizationId: mongoose.Types.ObjectId;
  orderId: mongoose.Types.ObjectId;
  orderNumber: string;
  awb: string;
  courierCode: string;
  courierName: string;
  serviceName: string;
  courierCategory?: CourierCategory;
  shipmentType?: ShipmentType;
  barcodeId?: mongoose.Types.ObjectId | null;
  barcodeSource?: 'inventory' | 'generated';
  status: ShipmentStatus;
  paymentMode: 'prepaid' | 'cod';
  codAmount: number;
  shippingCharge: number;
  codCharge: number;
  gstAmount: number;
  totalCharge: number;
  chargedWeightGrams: number;
  estimatedDeliveryDate?: Date | null;
  deliveredAt?: Date | null;
  pickupScheduledAt?: Date | null;
  pickupSnapshot: {
    label: string;
    contactName: string;
    phone: string;
    addressLine1: string;
    city: string;
    state: string;
    pincode: string;
  };
  deliverySnapshot: {
    name: string;
    phone: string;
    addressLine1: string;
    addressLine2?: string;
    city: string;
    state: string;
    pincode: string;
  };
  currentLocation?: string;
  labelUrl?: string;
  providerReference?: string;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const shipmentSchema = new Schema<IShipment>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    orderNumber: { type: String, required: true },
    awb: { type: String, required: true, unique: true, uppercase: true, trim: true },
    courierCode: { type: String, required: true, trim: true },
    courierName: { type: String, required: true, trim: true },
    serviceName: { type: String, required: true, trim: true },
    courierCategory: { type: String, enum: ['by_road', 'by_air', 'premium'], default: undefined },
    shipmentType: { type: String, enum: ['document', '1_5_kg', '1_kg'], default: undefined },
    barcodeId: { type: Schema.Types.ObjectId, ref: 'CourierBarcode', default: null },
    barcodeSource: { type: String, enum: ['inventory', 'generated'], default: 'generated' },
    status: {
      type: String,
      enum: [
        'pending',
        'ready_to_ship',
        'booked',
        'pickup_scheduled',
        'picked_up',
        'in_transit',
        'out_for_delivery',
        'delivered',
        'ndr',
        'rto_initiated',
        'rto_delivered',
        'cancelled',
      ],
      default: 'booked',
    },
    paymentMode: { type: String, enum: ['prepaid', 'cod'], required: true },
    codAmount: { type: Number, default: 0 },
    shippingCharge: { type: Number, required: true },
    codCharge: { type: Number, default: 0 },
    gstAmount: { type: Number, default: 0 },
    totalCharge: { type: Number, required: true },
    chargedWeightGrams: { type: Number, required: true },
    estimatedDeliveryDate: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    pickupScheduledAt: { type: Date, default: null },
    pickupSnapshot: {
      label: String,
      contactName: String,
      phone: String,
      addressLine1: String,
      city: String,
      state: String,
      pincode: String,
    },
    deliverySnapshot: {
      name: String,
      phone: String,
      addressLine1: String,
      addressLine2: String,
      city: String,
      state: String,
      pincode: String,
    },
    currentLocation: { type: String, default: '' },
    labelUrl: { type: String, default: '' },
    providerReference: { type: String, default: '' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  {
    timestamps: true,
    collection: 'shipments',
  },
);

shipmentSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
shipmentSchema.index({ organizationId: 1, orderId: 1 });
shipmentSchema.index({ courierCode: 1, status: 1 });

export const Shipment = mongoose.model<IShipment>('Shipment', shipmentSchema);
