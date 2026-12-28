import { withTransaction } from '../config/database';
import { cacheStore } from '../config/redis';
import { Errors } from '../common/errors';
import type { AuthContext } from '../common/types';
import { Organization } from '../models/Organization';
import { WalletTransaction, type WalletTxCategory } from '../models/WalletTransaction';
import { Invoice } from '../models/Invoice';
import { parsePagination } from '../common/normalize';
import { recordAudit } from './audit.service';
import type { Request } from 'express';

export interface PostLedgerInput {
  organizationId: string;
  type: 'credit' | 'debit';
  category: WalletTxCategory;
  amount: number;
  idempotencyKey: string;
  description: string;
  referenceType?: string;
  referenceId?: string;
  createdBy?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Posts an immutable ledger entry atomically inside a MongoDB transaction.
 * Guarantees idempotency (duplicate idempotencyKey returns existing entry safely)
 * and prevents negative wallet balances on debits.
 */
export async function postWalletLedger(input: PostLedgerInput) {
  const amount = Math.round(input.amount * 100) / 100;
  if (amount <= 0) {
    throw Errors.badRequest('Ledger amount must be greater than zero');
  }

  // Idempotency fast check
  const existing = await WalletTransaction.findOne({
    organizationId: input.organizationId,
    idempotencyKey: input.idempotencyKey,
  }).lean();
  if (existing) {
    return { transaction: existing, balanceAfter: existing.balanceAfter, duplicate: true };
  }

  return withTransaction(async (session) => {
    const org = await Organization.findById(input.organizationId).session(session);
    if (!org) throw Errors.notFound('Organization');

    const balanceBefore = Math.round((org.walletBalance || 0) * 100) / 100;
    const balanceAfter =
      input.type === 'credit'
        ? Math.round((balanceBefore + amount) * 100) / 100
        : Math.round((balanceBefore - amount) * 100) / 100;

    if (input.type === 'debit' && balanceAfter < 0) {
      throw Errors.insufficientFunds(balanceBefore, amount);
    }

    const [tx] = await WalletTransaction.create(
      [
        {
          organizationId: org._id,
          type: input.type,
          category: input.category,
          amount,
          balanceBefore,
          balanceAfter,
          idempotencyKey: input.idempotencyKey,
          referenceType: input.referenceType || '',
          referenceId: input.referenceId || '',
          description: input.description,
          status: 'completed',
          createdBy: input.createdBy || null,
          metadata: input.metadata || {},
        },
      ],
      { session },
    );

    org.walletBalance = balanceAfter;
    await org.save({ session });

    return { transaction: tx.toObject(), balanceAfter, duplicate: false };
  }).then(async (result) => {
    await cacheStore.del(`dash:${input.organizationId}`);
    return result;
  });
}

export async function getWalletSummary(organizationId: string) {
  const org = await Organization.findById(organizationId).select('walletBalance name').lean();
  if (!org) throw Errors.notFound('Organization');

  const agg = await WalletTransaction.aggregate([
    { $match: { organizationId: org._id, status: 'completed' } },
    {
      $group: {
        _id: { type: '$type', category: '$category' },
        total: { $sum: '$amount' },
      },
    },
  ]);

  let totalCredited = 0;
  let totalDebited = 0;
  let codRemitted = 0;
  let shippingSpend = 0;

  for (const row of agg) {
    if (row._id.type === 'credit') totalCredited += row.total;
    if (row._id.type === 'debit') totalDebited += row.total;
    if (row._id.category === 'cod_remittance') codRemitted += row.total;
    if (row._id.category === 'shipment_charge') shippingSpend += row.total;
  }

  return {
    balance: Math.round(org.walletBalance * 100) / 100,
    ledgerComputedBalance: Math.round((totalCredited - totalDebited) * 100) / 100,
    totalCredited: Math.round(totalCredited * 100) / 100,
    totalDebited: Math.round(totalDebited * 100) / 100,
    codRemitted: Math.round(codRemitted * 100) / 100,
    shippingSpend: Math.round(shippingSpend * 100) / 100,
  };
}

export async function listWalletTransactions(
  organizationId: string,
  query: Record<string, unknown>,
) {
  const { page, limit, skip } = parsePagination(query);
  const filter: Record<string, unknown> = { organizationId };
  if (query.category && typeof query.category === 'string') filter.category = query.category;
  if (query.type && (query.type === 'credit' || query.type === 'debit')) filter.type = query.type;

  const [items, total] = await Promise.all([
    WalletTransaction.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    WalletTransaction.countDocuments(filter),
  ]);

  return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

export async function rechargeWallet(
  auth: AuthContext,
  amount: number,
  paymentMethod: string,
  idempotencyKey: string,
  req?: Request,
) {
  const result = await postWalletLedger({
    organizationId: auth.organizationId,
    type: 'credit',
    category: 'recharge',
    amount,
    idempotencyKey,
    referenceType: 'payment',
    referenceId: `PAY-${Date.now()}`,
    description: `Wallet recharge via ${paymentMethod.toUpperCase()}`,
    createdBy: auth.userId,
    metadata: { paymentMethod, mode: 'sandbox' },
  });

  if (!result.duplicate) {
    await recordAudit({
      actorId: auth.userId,
      actorEmail: auth.email,
      organizationId: auth.organizationId,
      action: 'wallet.recharge',
      resource: 'wallet_transaction',
      resourceId: String(result.transaction._id),
      outcome: 'success',
      req,
      metadata: { amount, paymentMethod, balanceAfter: result.balanceAfter },
    });
  }

  return result;
}

export async function listInvoices(organizationId: string) {
  return Invoice.find({ organizationId }).sort({ createdAt: -1 }).limit(50).lean();
}
