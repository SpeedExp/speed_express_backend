import mongoose, { Schema, type Document } from 'mongoose';

export interface IPickupAddress extends Document {
  _id: mongoose.Types.ObjectId;
  organizationId: mongoose.Types.ObjectId;
  label: string;
  contactName: string;
  phone: string;
  email?: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
  isDefault: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const pickupAddressSchema = new Schema<IPickupAddress>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    label: { type: String, required: true, trim: true, maxlength: 80 },
    contactName: { type: String, required: true, trim: true, maxlength: 100 },
    phone: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true, default: '' },
    addressLine1: { type: String, required: true, trim: true, maxlength: 200 },
    addressLine2: { type: String, trim: true, maxlength: 200, default: '' },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    state: { type: String, required: true, trim: true, maxlength: 80 },
    pincode: { type: String, required: true, trim: true, match: /^\d{6}$/ },
    country: { type: String, default: 'India' },
    isDefault: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
  },
  {
    timestamps: true,
    collection: 'pickup_addresses',
  },
);

pickupAddressSchema.index({ organizationId: 1, isActive: 1 });
pickupAddressSchema.index({ organizationId: 1, isDefault: 1 });

export const PickupAddress = mongoose.model<IPickupAddress>('PickupAddress', pickupAddressSchema);
