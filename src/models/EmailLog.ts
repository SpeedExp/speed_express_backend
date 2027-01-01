import mongoose, { Schema, type Document } from 'mongoose';

export type EmailTemplateType =
  | 'welcome'
  | 'order_created_seller'
  | 'order_created_customer'
  | 'shipment_booked_invoice'
  | 'shipment_booked_customer'
  | 'shipment_status'
  | 'test'
  | 'otp'
  | 'other';

export interface IEmailLog extends Document {
  _id: mongoose.Types.ObjectId;
  organizationId?: mongoose.Types.ObjectId | null;
  template: EmailTemplateType;
  to: string;
  subject: string;
  referenceType?: string;
  referenceId?: string;
  provider: string;
  status: 'sent' | 'failed';
  messageId?: string;
  error?: string;
  createdAt: Date;
}

const emailLogSchema = new Schema<IEmailLog>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', default: null, index: true },
    template: {
      type: String,
      enum: [
        'welcome',
        'order_created_seller',
        'order_created_customer',
        'shipment_booked_invoice',
        'shipment_booked_customer',
        'shipment_status',
        'test',
        'otp',
        'other',
      ],
      default: 'other',
      index: true,
    },
    to: { type: String, required: true, lowercase: true, trim: true, index: true },
    subject: { type: String, required: true, trim: true },
    referenceType: { type: String, default: '' },
    referenceId: { type: String, default: '', index: true },
    provider: { type: String, default: 'console' },
    status: { type: String, enum: ['sent', 'failed'], default: 'sent', index: true },
    messageId: { type: String, default: '' },
    error: { type: String, default: '' },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: 'email_logs',
  },
);

emailLogSchema.index({ createdAt: -1 });

export const EmailLog = mongoose.model<IEmailLog>('EmailLog', emailLogSchema);
