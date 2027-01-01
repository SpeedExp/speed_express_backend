import path from 'path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const boolFromEnv = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return defaultValue;
      return v.toLowerCase() === 'true' || v === '1';
    });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['development', 'test', 'preprod', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  FRONTEND_URLS: z.string().default('http://localhost:3000'),
  COOKIE_DOMAIN: z.string().optional().default(''),
  SESSION_COOKIE_NAME: z.string().min(1).default('sx_session'),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),

  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),

  GOOGLE_CLIENT_ID: z.string().optional().default(''),

  REDIS_URL: z.string().optional().default('redis://127.0.0.1:6379'),
  REDIS_ENABLED: boolFromEnv(false),

  SESSION_SECRET: z.string().min(16, 'SESSION_SECRET must be at least 16 characters'),
  OTP_PEPPER: z.string().min(16, 'OTP_PEPPER must be at least 16 characters'),
  WEBHOOK_SECRET: z.string().min(16).default('dev-webhook-secret-change-in-production'),

  OTP_EXPIRY_MINUTES: z.coerce.number().int().min(1).max(30).default(5),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
  OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(10).max(600).default(45),
  OTP_EXPOSE_DEV_CODE: boolFromEnv(false),

  EMAIL_PROVIDER: z.enum(['console', 'resend', 'smtp']).default('console'),
  EMAIL_PROVIDER_API_KEY: z.string().optional().default(''),
  EMAIL_FROM: z.string().min(3).default('speedexpress072@gmail.com'),
  EMAIL_FROM_NAME: z.string().optional().default('Speed Express'),
  EMAIL_REPLY_TO: z.string().optional().default('speedexpress072@gmail.com'),
  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: boolFromEnv(false),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  PUBLIC_APP_URL: z.string().optional().default(''),

  SMS_PROVIDER: z.enum(['console', 'msg91', 'twilio']).default('console'),
  SMS_PROVIDER_API_KEY: z.string().optional().default(''),

  PAYMENT_PROVIDER: z.enum(['mock', 'razorpay']).default('mock'),
  PAYMENT_PROVIDER_KEY: z.string().optional().default(''),
  PAYMENT_PROVIDER_SECRET: z.string().optional().default(''),

  SEED_ADMIN_EMAIL: z.string().email().default('admin@speedxpress.in'),
  SEED_ADMIN_PASSWORD: z.string().min(8).default('SpeedAdmin@2026'),
  SEED_SELLER_EMAIL: z.string().email().default('seller@speedxpress.in'),
  SEED_SELLER_PASSWORD: z.string().min(8).default('SpeedSeller@2026'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  throw new Error('Environment validation failed. Check your .env file.');
}

const data = parsed.data;

export const env = {
  ...data,
  isProduction: data.NODE_ENV === 'production' || data.APP_ENV === 'production',
  isPreprod: data.APP_ENV === 'preprod',
  isTest: data.NODE_ENV === 'test' || data.APP_ENV === 'test',
  allowedOrigins: data.FRONTEND_URLS.split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter(Boolean),
};

export function isOriginAllowed(origin: string): boolean {
  const normalized = origin.trim().replace(/\/+$/, '');
  if (!normalized) return false;
  if (!env.isProduction && (normalized.startsWith('http://localhost:') || normalized.startsWith('http://127.0.0.1:'))) {
    return true;
  }
  return env.allowedOrigins.some((pattern) => {
    if (pattern === normalized) return true;
    // Support narrow wildcard subdomain entries, e.g. https://speed-express-frontend-*.vercel.app
    if (pattern.includes('*')) {
      const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[a-zA-Z0-9-]+');
      return new RegExp(`^${escaped}$`).test(normalized);
    }
    return false;
  });
}
