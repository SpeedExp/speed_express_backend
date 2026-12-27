import mongoose, { Schema, type Document } from 'mongoose';
import type { MembershipStatus, Role } from '../common/types';

export interface IMembership extends Document {
  _id: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  organizationId: mongoose.Types.ObjectId;
  role: Role;
  status: MembershipStatus;
  invitedBy?: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const membershipSchema = new Schema<IMembership>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    role: {
      type: String,
      enum: ['super_admin', 'org_owner', 'admin', 'manager', 'operations', 'finance', 'support'],
      required: true,
    },
    status: { type: String, enum: ['active', 'invited', 'suspended'], default: 'active' },
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  {
    timestamps: true,
    collection: 'memberships',
  },
);

membershipSchema.index({ userId: 1, organizationId: 1 }, { unique: true });
membershipSchema.index({ organizationId: 1, status: 1 });

export const Membership = mongoose.model<IMembership>('Membership', membershipSchema);
