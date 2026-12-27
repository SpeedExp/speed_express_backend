import mongoose, { Schema, type Document } from 'mongoose';

export type WalletTxType = 'credit' | 'debit';
export type WalletTxCategory =
  | 'recharge'
  | 'shipment_charge'
  | 'shipment_refund'
  | 'cod_remittance'
  | 'weight_dispute'
  | 'admin_adjustment';

export interface IWalletTransaction extends Document {
  _id: mongoose.Types.ObjectId;
  organizationId: mongoose.Types.ObjectId;
  type: WalletTxType;
  category: WalletTxCategory;
  amount: number; // Always positive; sign determined by type
  balanceBefore: number;
  balanceAfter: number;
  idempotencyKey: string;
  referenceType?: string;
  referenceId?: string;
  description: string;
  status: 'completed' | 'pending' | 'failed';
  createdBy?: mongoose.Types.ObjectId | null;
  metadata?: Record<string, unknown>;
  createdAt: Date;
}

const walletTransactionSchema = new Schema<IWalletTransaction>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    type: { type: String, enum: ['credit', 'debit'], required: true },
    category: {
      type: String,
      enum: [
        'recharge',
        'shipment_charge',
        'shipment_refund',
        'cod_remittance',
        'weight_dispute',
        'admin_adjustment',
      ],
      required: true,
    },
    amount: { type: Number, required: true, min: 0.01 },
    balanceBefore: { type: Number, required: true },
    balanceAfter: { type: Number, required: true },
    idempotencyKey: { type: String, required: true, trim: true },
    referenceType: { type: String, default: '' },
    referenceId: { type: String, default: '' },
    description: { type: String, required: true, maxlength: 300 },
    status: { type: String, enum: ['completed', 'pending', 'failed'], default: 'completed' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: 'wallet_transactions',
  },
);

// Immutable ledger: prevent duplicate posting for the same org + idempotency key
walletTransactionSchema.index({ organizationId: 1, idempotencyKey: 1 }, { unique: true });
walletTransactionSchema.index({ organizationId: 1, createdAt: -1 });
walletTransactionSchema.index({ organizationId: 1, category: 1, createdAt: -1 });

export const WalletTransaction = mongoose.model<IWalletTransaction>(
  'WalletTransaction',
  walletTransactionSchema,
);
