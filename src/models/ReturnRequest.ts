import mongoose, { Schema, type Document } from 'mongoose';

export interface IReturnRequest extends Document {
  _id: mongoose.Types.ObjectId;
  organizationId: mongoose.Types.ObjectId;
  shipmentId?: mongoose.Types.ObjectId | null;
  awb: string;
  customerName: string;
  customerPhone: string;
  reason: string;
  status: 'requested' | 'approved' | 'pickup_scheduled' | 'in_transit' | 'received' | 'rejected';
  reverseAwb?: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const returnRequestSchema = new Schema<IReturnRequest>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: 'Shipment', default: null },
    awb: { type: String, required: true, uppercase: true },
    customerName: { type: String, required: true, trim: true },
    customerPhone: { type: String, required: true, trim: true },
    reason: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: ['requested', 'approved', 'pickup_scheduled', 'in_transit', 'received', 'rejected'],
      default: 'requested',
    },
    reverseAwb: { type: String, default: '' },
    notes: { type: String, default: '' },
  },
  {
    timestamps: true,
    collection: 'return_requests',
  },
);

returnRequestSchema.index({ organizationId: 1, status: 1, createdAt: -1 });

export const ReturnRequest = mongoose.model<IReturnRequest>('ReturnRequest', returnRequestSchema);
