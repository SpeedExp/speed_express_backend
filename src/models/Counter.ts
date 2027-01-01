import mongoose, { Schema, type Document } from 'mongoose';

interface ICounter extends Document {
  key: string;
  seq: number;
}

const counterSchema = new Schema<ICounter>(
  {
    key: { type: String, required: true, unique: true },
    seq: { type: Number, default: 0 },
  },
  { collection: 'counters' },
);

const Counter =
  (mongoose.models.Counter as mongoose.Model<ICounter>) ||
  mongoose.model<ICounter>('Counter', counterSchema);

/**
 * Generates sequential, gap-free Indian GST financial-year invoice numbers,
 * e.g. "SX/26-27/00001".
 */
export async function nextInvoiceNumber(now = new Date()): Promise<string> {
  const year = now.getFullYear();
  const month = now.getMonth(); // 0-indexed; FY starts April (3)
  const fyStart = month >= 3 ? year : year - 1;
  const fyLabel = `${String(fyStart).slice(-2)}-${String(fyStart + 1).slice(-2)}`;
  const key = `invoice:${fyLabel}`;

  const doc = await Counter.findOneAndUpdate(
    { key },
    { $inc: { seq: 1 } },
    { upsert: true, new: true },
  ).lean();

  const seqStr = String(doc?.seq ?? 1).padStart(5, '0');
  return `SX/${fyLabel}/${seqStr}`;
}
