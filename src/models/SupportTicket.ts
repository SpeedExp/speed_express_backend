import mongoose, { Schema, type Document } from 'mongoose';

export interface ISupportTicket extends Document {
  _id: mongoose.Types.ObjectId;
  ticketNumber: string;
  organizationId: mongoose.Types.ObjectId;
  createdByEmail: string;
  subject: string;
  category: 'delivery_delay' | 'ndr_issue' | 'billing' | 'cod_payout' | 'technical' | 'other';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  awb?: string;
  description: string;
  resolutionNote?: string;
  createdAt: Date;
  updatedAt: Date;
}

const supportTicketSchema = new Schema<ISupportTicket>(
  {
    ticketNumber: { type: String, required: true, unique: true, uppercase: true },
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    createdByEmail: { type: String, required: true, lowercase: true, trim: true },
    subject: { type: String, required: true, trim: true, maxlength: 160 },
    category: {
      type: String,
      enum: ['delivery_delay', 'ndr_issue', 'billing', 'cod_payout', 'technical', 'other'],
      default: 'delivery_delay',
    },
    priority: {
      type: String,
      enum: ['low', 'medium', 'high', 'urgent'],
      default: 'medium',
    },
    status: {
      type: String,
      enum: ['open', 'in_progress', 'resolved', 'closed'],
      default: 'open',
      index: true,
    },
    awb: { type: String, uppercase: true, trim: true, default: '' },
    description: { type: String, required: true, maxlength: 1000 },
    resolutionNote: { type: String, default: '', maxlength: 600 },
  },
  {
    timestamps: true,
    collection: 'support_tickets',
  },
);

supportTicketSchema.index({ organizationId: 1, status: 1, createdAt: -1 });

export const SupportTicket = mongoose.model<ISupportTicket>('SupportTicket', supportTicketSchema);
