import crypto from 'crypto';
import argon2 from 'argon2';
import { env } from '../config/env';

const ARGON2_OPTIONS: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 19456, // 19 MiB (OWASP recommended baseline)
  timeCost: 2,
  parallelism: 1,
};

let dummyHashPromise: Promise<string> | null = null;

function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = argon2.hash('timing-safe-dummy-password-speedxpress', ARGON2_OPTIONS);
  }
  return dummyHashPromise;
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/**
 * Prevents timing-based user enumeration when email does not exist.
 */
export async function verifyDummyPassword(password: string): Promise<void> {
  const dummy = await getDummyHash();
  try {
    await argon2.verify(dummy, password);
  } catch {
    // ignore
  }
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function hashOtp(contact: string, purpose: string, otp: string): string {
  return crypto
    .createHmac('sha256', env.OTP_PEPPER)
    .update(`${contact}:${purpose}:${otp}`)
    .digest('hex');
}

export function generateSixDigitOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

export function signWebhookPayload(payload: string, secret: string = env.WEBHOOK_SECRET): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

export function verifyWebhookSignature(
  payload: string,
  signature: string,
  secret: string = env.WEBHOOK_SECRET,
): boolean {
  const expected = signWebhookPayload(payload, secret);
  return timingSafeEqualHex(expected, signature);
}
