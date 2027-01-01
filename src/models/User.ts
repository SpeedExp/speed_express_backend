import mongoose, { Schema, type Document } from 'mongoose';
import type { AccountType, AdminPermission, UserStatus } from '../common/types';

export interface IUser extends Document {
  _id: mongoose.Types.ObjectId;
  name: string;
  email: string;
  phone?: string | null;
  passwordHash?: string | null;
  authProvider: 'local' | 'google' | 'both';
  googleId?: string | null;
  avatarUrl?: string;
  emailVerifiedAt?: Date | null;
  phoneVerifiedAt?: Date | null;
  status: UserStatus;
  accountType?: AccountType;
  adminPermissions: AdminPermission[];
  isSuperAdmin: boolean;
  lastLoginAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    phone: { type: String, unique: true, sparse: true, trim: true, default: undefined },
    passwordHash: { type: String, default: null, select: false },
    authProvider: { type: String, enum: ['local', 'google', 'both'], default: 'local' },
    googleId: { type: String, unique: true, sparse: true, default: undefined },
    avatarUrl: { type: String, default: '' },
    emailVerifiedAt: { type: Date, default: null },
    phoneVerifiedAt: { type: Date, default: null },
    status: {
      type: String,
      enum: ['pending_verification', 'active', 'suspended'],
      default: 'active',
      index: true,
    },
    accountType: {
      type: String,
      enum: ['super_admin', 'admin', 'employee', 'seller'],
      default: 'seller',
      index: true,
    },
    adminPermissions: {
      type: [String],
      default: [],
    },
    isSuperAdmin: { type: Boolean, default: false },
    lastLoginAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'users',
  },
);

userSchema.pre('save', function syncSuperAdminAccountType(next) {
  if (this.isSuperAdmin && this.accountType !== 'super_admin') {
    this.accountType = 'super_admin';
  }
  next();
});

export const User = mongoose.model<IUser>('User', userSchema);
