import mongoose, { Schema, type Document } from 'mongoose';
import type { OrgPlan, OrgStatus } from '../common/types';

export interface IOrganization extends Document {
  _id: mongoose.Types.ObjectId;
  name: string;
  slug: string;
  ownerId: mongoose.Types.ObjectId;
  plan: OrgPlan;
  status: OrgStatus;
  walletBalance: number; // Cached read model; source of truth is immutable wallet_transactions ledger
  gstin?: string;
  pan?: string;
  website?: string;
  supportEmail?: string;
  supportPhone?: string;
  billing: {
    legalName?: string;
    addressLine1?: string;
    city?: string;
    state?: string;
    pincode?: string;
    email?: string;
    phone?: string;
  };
  webhookUrl?: string;
  webhookSecret?: string;
  settings: {
    defaultCourier?: string;
    autoSelectCheapest: boolean;
    codEnabled: boolean;
    notificationsEnabled: boolean;
    brandColor: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

const organizationSchema = new Schema<IOrganization>(
  {
    name: { type: String, required: true, trim: true, maxlength: 140 },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    plan: { type: String, enum: ['starter', 'growth', 'enterprise'], default: 'starter' },
    status: { type: String, enum: ['active', 'suspended', 'pending_kyc'], default: 'active', index: true },
    walletBalance: { type: Number, default: 0 },
    gstin: { type: String, trim: true, uppercase: true, default: '' },
    pan: { type: String, trim: true, uppercase: true, default: '' },
    website: { type: String, trim: true, default: '' },
    supportEmail: { type: String, trim: true, lowercase: true, default: '' },
    supportPhone: { type: String, trim: true, default: '' },
    billing: {
      legalName: { type: String, trim: true, maxlength: 160, default: '' },
      addressLine1: { type: String, trim: true, maxlength: 240, default: '' },
      city: { type: String, trim: true, maxlength: 80, default: '' },
      state: { type: String, trim: true, maxlength: 80, default: '' },
      pincode: { type: String, trim: true, default: '' },
      email: { type: String, trim: true, lowercase: true, default: '' },
      phone: { type: String, trim: true, default: '' },
    },
    webhookUrl: { type: String, trim: true, default: '' },
    webhookSecret: { type: String, default: '', select: false },
    settings: {
      defaultCourier: { type: String, default: 'speedx-express' },
      autoSelectCheapest: { type: Boolean, default: true },
      codEnabled: { type: Boolean, default: true },
      notificationsEnabled: { type: Boolean, default: true },
      brandColor: { type: String, default: '#0284c7' },
    },
  },
  {
    timestamps: true,
    collection: 'organizations',
  },
);

export const Organization = mongoose.model<IOrganization>('Organization', organizationSchema);
