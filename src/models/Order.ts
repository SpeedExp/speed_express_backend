import mongoose, { Schema, type Document } from 'mongoose';

export type OrderStatus = 'pending' | 'ready_to_ship' | 'booked' | 'cancelled' | 'delivered';
export type PaymentMode = 'prepaid' | 'cod';

export interface IOrderItem {
  name: string;
  sku?: string;
  quantity: number;
  unitPrice: number;
  weightGrams?: number;
}

export interface IOrder extends Document {
  _id: mongoose.Types.ObjectId;
  organizationId: mongoose.Types.ObjectId;
  orderNumber: string;
  externalOrderId?: string;
  channel: 'manual' | 'csv_bulk' | 'shopify' | 'woocommerce' | 'api';
  status: OrderStatus;
  paymentMode: PaymentMode;
  orderValue: number;
  codAmount: number;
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
  pickupAddressId?: mongoose.Types.ObjectId | null;
  items: IOrderItem[];
  packageDetails: {
    weightGrams: number;
    lengthCm: number;
    breadthCm: number;
    heightCm: number;
    volumetricWeightGrams: number;
    chargedWeightGrams: number;
  };
  notes?: string;
  shipmentId?: mongoose.Types.ObjectId | null;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const orderItemSchema = new Schema<IOrderItem>(
  {
    name: { type: String, required: true, trim: true },
    sku: { type: String, trim: true, default: '' },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    weightGrams: { type: Number, default: 250, min: 1 },
  },
  { _id: false },
);

const orderSchema = new Schema<IOrder>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    orderNumber: { type: String, required: true, trim: true },
    externalOrderId: { type: String, trim: true, default: '' },
    channel: {
      type: String,
      enum: ['manual', 'csv_bulk', 'shopify', 'woocommerce', 'api'],
      default: 'manual',
    },
    status: {
      type: String,
      enum: ['pending', 'ready_to_ship', 'booked', 'cancelled', 'delivered'],
      default: 'ready_to_ship',
    },
    paymentMode: { type: String, enum: ['prepaid', 'cod'], required: true, default: 'prepaid' },
    orderValue: { type: Number, required: true, min: 0 },
    codAmount: { type: Number, default: 0, min: 0 },
    customer: {
      name: { type: String, required: true, trim: true },
      phone: { type: String, required: true, trim: true },
      email: { type: String, trim: true, lowercase: true, default: '' },
      addressLine1: { type: String, required: true, trim: true },
      addressLine2: { type: String, trim: true, default: '' },
      city: { type: String, required: true, trim: true },
      state: { type: String, required: true, trim: true },
      pincode: { type: String, required: true, trim: true, match: /^\d{6}$/ },
    },
    pickupAddressId: { type: Schema.Types.ObjectId, ref: 'PickupAddress', default: null },
    items: { type: [orderItemSchema], default: [] },
    packageDetails: {
      weightGrams: { type: Number, required: true, min: 50 },
      lengthCm: { type: Number, required: true, min: 1 },
      breadthCm: { type: Number, required: true, min: 1 },
      heightCm: { type: Number, required: true, min: 1 },
      volumetricWeightGrams: { type: Number, required: true, min: 1 },
      chargedWeightGrams: { type: Number, required: true, min: 50 },
    },
    notes: { type: String, default: '', maxlength: 500 },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  {
    timestamps: true,
    collection: 'orders',
  },
);

orderSchema.index({ organizationId: 1, orderNumber: 1 }, { unique: true });
orderSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
orderSchema.index({ organizationId: 1, 'customer.pincode': 1 });

export const Order = mongoose.model<IOrder>('Order', orderSchema);
