import mongoose, { Schema, type Document } from 'mongoose';

export type OtpPurpose = 'verify_email' | 'verify_phone' | 'login' | 'reset_password';

export interface IOtpRecord extends Document {
  _id: mongoose.Types.ObjectId;
  userId?: mongoose.Types.ObjectId | null;
  contact: string;
  channel: 'email' | 'sms';
  purpose: OtpPurpose;
  otpHash: string;
  expiresAt: Date;
  attempts: number;
  maxAttempts: number;
  consumedAt?: Date | null;
  resendCount: number;
  lastSentAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const otpRecordSchema = new Schema<IOtpRecord>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    contact: { type: String, required: true, trim: true },
    channel: { type: String, enum: ['email', 'sms'], required: true },
    purpose: {
      type: String,
      enum: ['verify_email', 'verify_phone', 'login', 'reset_password'],
      required: true,
    },
    otpHash: { type: String, required: true, select: false },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    consumedAt: { type: Date, default: null },
    resendCount: { type: Number, default: 0 },
    lastSentAt: { type: Date, default: () => new Date() },
  },
  {
    timestamps: true,
    collection: 'otp_records',
  },
);

otpRecordSchema.index({ contact: 1, purpose: 1, createdAt: -1 });
otpRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 300 });

export const OtpRecord = mongoose.model<IOtpRecord>('OtpRecord', otpRecordSchema);
