import mongoose, { Schema, type Document } from 'mongoose';
import type { UserStatus } from '../common/types';

export interface IUser extends Document {
  _id: mongoose.Types.ObjectId;
  name: string;
  email: string;
  phone: string;
  passwordHash: string;
  emailVerifiedAt?: Date | null;
  phoneVerifiedAt?: Date | null;
  status: UserStatus;
  isSuperAdmin: boolean;
  lastLoginAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    phone: { type: String, required: true, unique: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    emailVerifiedAt: { type: Date, default: null },
    phoneVerifiedAt: { type: Date, default: null },
    status: {
      type: String,
      enum: ['pending_verification', 'active', 'suspended'],
      default: 'active',
      index: true,
    },
    isSuperAdmin: { type: Boolean, default: false },
    lastLoginAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'users',
  },
);

export const User = mongoose.model<IUser>('User', userSchema);
