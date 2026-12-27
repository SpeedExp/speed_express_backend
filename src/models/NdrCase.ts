import mongoose, { Schema, type Document } from 'mongoose';

export interface INdrCase extends Document {
  _id: mongoose.Types.ObjectId;
  organizationId: mongoose.Types.ObjectId;
  shipmentId: mongoose.Types.ObjectId;
  awb: string;
  reason: string;
  attempts: number;
  status: 'open' | 'reattempt_requested' | 'rto_requested' | 'resolved';
  actionNote?: string;
  reattemptDate?: Date | null;
  resolvedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const ndrCaseSchema = new Schema<INdrCase>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', required: true },
    awb: { type: String, required: true, uppercase: true },
    reason: { type: String, required: true, trim: true },
    attempts: { type: Number, default: 1, min: 1 },
    status: {
      type: String,
      enum: ['open', 'reattempt_requested', 'rto_requested', 'resolved'],
      default: 'open',
    },
    actionNote: { type: String, default: '' },
    reattemptDate: { type: Date, default: null },
    resolvedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    collection: 'ndr_cases',
  },
);

ndrCaseSchema.index({ organizationId: 1, status: 1, createdAt: -1 });

export const NdrCase = mongoose.model<INdrCase>('NdrCase', ndrCaseSchema);
