import mongoose, { Schema, type Document } from 'mongoose';

export interface IWebhookEvent extends Document {
  _id: mongoose.Types.ObjectId;
  provider: string;
  eventId: string;
  awb?: string;
  payload: Record<string, unknown>;
  status: 'received' | 'processed' | 'failed';
  errorMessage?: string;
  processedAt?: Date | null;
  createdAt: Date;
}

const webhookEventSchema = new Schema<IWebhookEvent>(
  {
    provider: { type: String, required: true, lowercase: true, trim: true },
    eventId: { type: String, required: true, trim: true },
    awb: { type: String, uppercase: true, default: '' },
    payload: { type: Schema.Types.Mixed, required: true },
    status: { type: String, enum: ['received', 'processed', 'failed'], default: 'received' },
    errorMessage: { type: String, default: '' },
    processedAt: { type: Date, default: null },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: 'webhook_events',
  },
);

webhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });
webhookEventSchema.index({ awb: 1, createdAt: -1 });

export const WebhookEvent = mongoose.model<IWebhookEvent>('WebhookEvent', webhookEventSchema);
