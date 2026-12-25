import { z } from 'zod';
import { logger } from './logger.ts';

const baseEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_URL: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  JWT_SECRET: z.string().optional(),
  CREDENTIALS_KEY: z.string().optional(),
  MONGODB_URI: z.string().optional(),
  MONGODB_DB_NAME: z.string().default('flowpilot'),
  REDIS_URL: z.string().optional(),
  CORS_ALLOWED_ORIGINS: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_SECURE: z
    .string()
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().default('FlowPilot <no-reply@flowpilot.local>'),
  QUEUE_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
  ENABLE_WORKER_IN_APP: z
    .string()
    .optional()
    .transform((v) => v !== 'false' && v !== '0'),
});

export interface ValidatedEnv {
  NODE_ENV: 'development' | 'production' | 'test';
  isProduction: boolean;
  PORT: number;
  APP_URL?: string;
  GEMINI_API_KEY?: string;
  JWT_SECRET?: string;
  CREDENTIALS_KEY?: string;
  MONGODB_URI?: string;
  MONGODB_DB_NAME: string;
  REDIS_URL?: string;
  CORS_ALLOWED_ORIGINS: string[];
  SMTP_HOST?: string;
  SMTP_PORT: number;
  SMTP_SECURE: boolean;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_FROM: string;
  QUEUE_CONCURRENCY: number;
  ENABLE_WORKER_IN_APP: boolean;
}

let cachedEnv: ValidatedEnv | null = null;

export function loadAndValidateEnv(): ValidatedEnv {
  if (cachedEnv) return cachedEnv;

  const parsed = baseEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const raw = parsed.data;
  const isProduction = raw.NODE_ENV === 'production';
  const corsOrigins = (raw.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);

  if (isProduction) {
    const missing: string[] = [];
    if (!raw.JWT_SECRET || raw.JWT_SECRET.trim().length < 32) {
      missing.push('JWT_SECRET (must be at least 32 characters)');
    }
    if (!raw.CREDENTIALS_KEY || raw.CREDENTIALS_KEY.trim().length < 32) {
      missing.push('CREDENTIALS_KEY (must be at least 32 characters)');
    }
    if (!raw.MONGODB_URI || raw.MONGODB_URI.trim().length === 0) {
      missing.push('MONGODB_URI (MongoDB is required in production; JSON fallback is disabled)');
    }
    if (!raw.REDIS_URL || raw.REDIS_URL.trim().length === 0) {
      missing.push('REDIS_URL (Redis/BullMQ is required in production)');
    }
    if (corsOrigins.length === 0) {
      missing.push('CORS_ALLOWED_ORIGINS (explicit origin allowlist required in production)');
    }
    if (missing.length > 0) {
      throw new Error(`Production startup aborted — missing/invalid env vars: ${missing.join(', ')}`);
    }
  } else {
    if (!raw.MONGODB_URI) {
      logger.warn('MONGODB_URI not set; running with local persistent JSON store (development/preview mode only).');
    }
    if (!raw.REDIS_URL) {
      logger.warn('REDIS_URL not set; running with in-process worker queue (development/preview mode only).');
    }
    if (!raw.SMTP_HOST) {
      logger.warn('SMTP_HOST not set; email nodes will record to sandbox outbox instead of sending live SMTP.');
    }
  }

  cachedEnv = {
    NODE_ENV: raw.NODE_ENV,
    isProduction,
    PORT: raw.PORT,
    APP_URL: raw.APP_URL?.trim() || undefined,
    GEMINI_API_KEY: raw.GEMINI_API_KEY?.trim() || undefined,
    JWT_SECRET: raw.JWT_SECRET?.trim() || undefined,
    CREDENTIALS_KEY: raw.CREDENTIALS_KEY?.trim() || undefined,
    MONGODB_URI: raw.MONGODB_URI?.trim() || undefined,
    MONGODB_DB_NAME: raw.MONGODB_DB_NAME.trim() || 'flowpilot',
    REDIS_URL: raw.REDIS_URL?.trim() || undefined,
    CORS_ALLOWED_ORIGINS: corsOrigins,
    SMTP_HOST: raw.SMTP_HOST?.trim() || undefined,
    SMTP_PORT: raw.SMTP_PORT,
    SMTP_SECURE: raw.SMTP_SECURE,
    SMTP_USER: raw.SMTP_USER?.trim() || undefined,
    SMTP_PASS: raw.SMTP_PASS || undefined,
    SMTP_FROM: raw.SMTP_FROM,
    QUEUE_CONCURRENCY: raw.QUEUE_CONCURRENCY,
    ENABLE_WORKER_IN_APP: raw.ENABLE_WORKER_IN_APP,
  };

  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}
