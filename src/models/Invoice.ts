import mongoose, { Schema, type Document } from 'mongoose';

export interface IInvoice extends Document {
  _id: mongoose.Types.ObjectId;
  organizationId: mongoose.Types.ObjectId;
  invoiceNumber: string;
  periodStart: Date;
  periodEnd: Date;
  subtotal: number;
  gstAmount: number;
  totalAmount: number;
  shipmentCount: number;
  status: 'paid' | 'issued' | 'overdue';
  createdAt: Date;
  updatedAt: Date;
}

const invoiceSchema = new Schema<IInvoice>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    invoiceNumber: { type: String, required: true, unique: true },
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    subtotal: { type: Number, required: true },
    gstAmount: { type: Number, required: true },
    totalAmount: { type: Number, required: true },
    shipmentCount: { type: Number, default: 0 },
    status: { type: String, enum: ['paid', 'issued', 'overdue'], default: 'paid' },
  },
  {
    timestamps: true,
    collection: 'invoices',
  },
);

invoiceSchema.index({ organizationId: 1, createdAt: -1 });

export const Invoice = mongoose.model<IInvoice>('Invoice', invoiceSchema);
