import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../.env') });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  APP_NAME: z.string().default('EventFlow OS'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TIMEZONE: z.string().default('Asia/Kolkata'),

  FRONTEND_URL: z.string().default('http://localhost:5173'),
  BACKEND_PUBLIC_URL: z.string().default(''),
  CORS_ORIGINS: z.string().default('http://localhost:5173,http://localhost:4173'),

  MONGODB_URI: z.string().default('mongodb://localhost:27017/eventflow_os'),
  MONGODB_DB_NAME: z.string().default('eventflow_os'),
  USE_IN_MEMORY_MONGO: z.string().default('false').transform((v) => v === 'true'),

  JWT_ACCESS_SECRET: z.string().min(16).default('dev-access-secret-key-change-in-production-32chars'),
  JWT_REFRESH_SECRET: z.string().min(16).default('dev-refresh-secret-key-change-in-production-32chars'),
  COOKIE_SECURE: z.string().default('false').transform((v) => v === 'true'),
  QR_SIGNING_SECRET: z.string().min(16).default('dev-qr-signing-secret-key-change-in-prod-32chars'),
  OTP_EXPIRES_MINUTES: z.coerce.number().int().positive().default(10),

  ADMIN_EMAIL: z.string().email().default('admin@eventflowos.in'),
  ADMIN_NAME: z.string().default('EventFlow Admin'),
  ADMIN_PASSWORD: z.string().min(8).default('EventFlow@Admin2026!'),
  STAFF_EMAIL: z.string().email().default('staff@eventflowos.in'),
  STAFF_PASSWORD: z.string().min(8).default('EventFlow@Staff2026!'),

  RESERVATION_EXPIRY_MINUTES: z.coerce.number().int().positive().default(15),
  MAX_TICKETS_PER_BOOKING: z.coerce.number().int().positive().default(10),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(500),
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_OTP_MAX: z.coerce.number().int().positive().default(8),

  PAYMENT_PROVIDER_MODE: z.enum(['development', 'phonepe_uat', 'phonepe_prod']).default('development'),
  PHONEPE_MERCHANT_ID: z.string().default(''),
  PHONEPE_SALT_KEY: z.string().default(''),
  PHONEPE_SALT_INDEX: z.string().default('1'),
  PHONEPE_BASE_URL: z.string().default('https://api-preprod.phonepe.com/apis/pg-sandbox'),
  PHONEPE_WEBHOOK_USERNAME: z.string().default(''),
  PHONEPE_WEBHOOK_PASSWORD: z.string().default(''),
  PHONEPE_CALLBACK_URL: z.string().default('http://localhost:4000/api/v1/payments/webhook/phonepe'),
  PHONEPE_REDIRECT_URL: z.string().default('http://localhost:5173/payment/callback'),

  WHATSAPP_PROVIDER_MODE: z.enum(['development', 'twilio']).default('development'),
  TWILIO_API_URL: z.string().default('https://api.twilio.com/2010-04-01'),
  TWILIO_ACCOUNT_SID: z.string().default(''),
  TWILIO_AUTH_TOKEN: z.string().default(''),
  TWILIO_WHATSAPP_FROM: z.string().default('whatsapp:+14155238886'),
  TWILIO_WHATSAPP_CONTENT_SID: z.string().default(''),

  EMAIL_PROVIDER_MODE: z.enum(['development', 'smtp']).default('development'),
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: z.coerce.number().int().default(587),
  SMTP_SECURE: z.string().default('false').transform((v) => v === 'true'),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  EMAIL_FROM: z.string().default('EventFlow OS <tickets@eventflow.local>'),

  STORAGE_PROVIDER_MODE: z.enum(['local', 's3', 'mongodb']).default('local'),
  LOCAL_STORAGE_PATH: z.string().default(path.resolve(process.cwd(), 'storage')),
  S3_ENDPOINT: z.string().default(''),
  S3_REGION: z.string().default('ap-south-1'),
  S3_BUCKET: z.string().default('eventflow-os-assets'),
  S3_ACCESS_KEY_ID: z.string().default(''),
  S3_SECRET_ACCESS_KEY: z.string().default(''),
  S3_FORCE_PATH_STYLE: z.string().default('true').transform((v) => v === 'true'),

  DEFAULT_EVENT_CODE: z.string().default('NOD'),
  DEFAULT_EVENT_NAME: z.string().default('Night of Devotion'),
  DEFAULT_EVENT_SUBTITLE: z.string().default('Nirantaram Sanatanam'),
  DEFAULT_EVENT_DATE: z.string().default('2026-12-05T18:00:00+05:30'),
  DEFAULT_VENUE_NAME: z.string().default('Exhibition Grounds'),
  DEFAULT_VENUE_ADDRESS: z
    .string()
    .default('GAIL Office / A.V. Apparao Road area, Rajahmundry, Andhra Pradesh, India'),
});

export const env = envSchema.parse(process.env);
export type Env = typeof env;
