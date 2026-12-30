import mongoose, { Schema, type Document } from 'mongoose';
import type { CourierCategory, ShipmentType } from './CourierBarcode';

export interface ICourierRateCard extends Document {
  _id: mongoose.Types.ObjectId;
  courierCode: string;
  courierName: string;
  serviceName: string;
  mode: 'air' | 'surface';
  courierCategory: CourierCategory;
  availableShipmentTypes: ShipmentType[];
  useBarcodeInventory: boolean;
  awbPrefix: string;
  base500g: number;
  extra500g: number;
  codPercent: number; // e.g. 0.018 = 1.8%
  codMin: number;
  platformMarkupPercent: number; // Speed Express margin %
  speedBonusDays: number;
  rating: number;
  features: string[];
  isActive: boolean;
  updatedBy?: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const courierRateCardSchema = new Schema<ICourierRateCard>(
  {
    courierCode: { type: String, required: true, unique: true, lowercase: true, trim: true },
    courierName: { type: String, required: true, trim: true },
    serviceName: { type: String, required: true, trim: true },
    mode: { type: String, enum: ['air', 'surface'], required: true },
    courierCategory: {
      type: String,
      enum: ['by_road', 'by_air', 'premium'],
      default: 'by_road',
      index: true,
    },
    availableShipmentTypes: {
      type: [String],
      enum: ['document', '1_5_kg', '1_kg'],
      default: ['document', '1_5_kg', '1_kg'],
    },
    useBarcodeInventory: { type: Boolean, default: true },
    awbPrefix: { type: String, required: true, uppercase: true, trim: true, maxlength: 6 },
    base500g: { type: Number, required: true, min: 1 },
    extra500g: { type: Number, required: true, min: 0 },
    codPercent: { type: Number, required: true, min: 0, max: 0.25, default: 0.018 },
    codMin: { type: Number, required: true, min: 0, default: 25 },
    platformMarkupPercent: { type: Number, required: true, min: 0, max: 100, default: 10 },
    speedBonusDays: { type: Number, default: 0 },
    rating: { type: Number, default: 4.5, min: 1, max: 5 },
    features: { type: [String], default: [] },
    isActive: { type: Boolean, default: true, index: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  {
    timestamps: true,
    collection: 'courier_rate_cards',
  },
);

export const CourierRateCard = mongoose.model<ICourierRateCard>(
  'CourierRateCard',
  courierRateCardSchema,
);
