import crypto from 'crypto';

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Normalizes Indian / international phone numbers to E.164 format.
 * Defaults bare 10-digit numbers to +91.
 */
export function normalizePhone(phone: string): string {
  const trimmed = phone.trim().replace(/[\s\-()]/g, '');
  if (trimmed.startsWith('+')) {
    return '+' + trimmed.slice(1).replace(/\D/g, '');
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  return `+${digits}`;
}

export function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const suffix = crypto.randomBytes(2).toString('hex');
  return `${base || 'org'}-${suffix}`;
}

export function generateOrderNumber(): string {
  const datePart = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 9999);
  return `ORD-${datePart}-${rand}`;
}

export function generateAwb(prefix = 'SX'): string {
  const digits = String(crypto.randomInt(100000000, 999999999));
  return `${prefix.toUpperCase()}${digits}`;
}

export function generateInvoiceNumber(): string {
  const ym = new Date().toISOString().slice(0, 7).replace('-', '');
  const rand = crypto.randomInt(10000, 99999);
  return `INV-${ym}-${rand}`;
}

export function generateTicketNumber(): string {
  const rand = crypto.randomInt(100000, 999999);
  return `TKT-${rand}`;
}

export function parsePagination(query: Record<string, unknown>, defaultLimit = 20, maxLimit = 100) {
  const page = Math.max(1, Number.parseInt(String(query.page ?? '1'), 10) || 1);
  const limit = Math.min(
    maxLimit,
    Math.max(1, Number.parseInt(String(query.limit ?? String(defaultLimit)), 10) || defaultLimit),
  );
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}
