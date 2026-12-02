import { z } from 'zod';
import { databaseUrl, parsePepper, withCredentials } from '@igw/core';

/** DB login role for data-api: member of igw_data only (T10, S23). */
export const DATA_DB_ROLE = 'igw_data_app';

export interface DataConfig {
  port: number;
  trustProxy: boolean;
  dbUrl: string;
  pepper: Buffer;
  /** Login for saved queries (member of igw_query only: SELECT on curated.* and data.*). Unset: /v1/queries answers 503. */
  queryDbUrl?: string;
  /** Cloud only: wake the internal puller after a sheet change signal (Vercel binding). */
  puller?: { url: string; secret: string };
}

const schema = z.object({
  DATA_API_PORT: z.coerce.number().int().min(1).max(65535).default(8000),
  DATA_API_DB_PASSWORD: z.string().min(24, 'DATA_API_DB_PASSWORD must be at least 24 characters'),
  API_KEY_PEPPER: z.string().min(1, 'API_KEY_PEPPER is required'),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  PULLER_URL: z.url().optional(),
  QUERY_DB_PASSWORD: z.string().min(24).optional(),
  PULLER_TRIGGER_SECRET: z.string().min(32).optional(),
});

export function loadConfig(env: Record<string, string | undefined> = process.env): DataConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`data-api configuration invalid: ${problems}`);
  }
  const e = parsed.data;
  return {
    port: e.DATA_API_PORT,
    trustProxy: e.TRUST_PROXY === 'true',
    pepper: parsePepper(e.API_KEY_PEPPER),
    ...(e.PULLER_URL && e.PULLER_TRIGGER_SECRET ? { puller: { url: e.PULLER_URL, secret: e.PULLER_TRIGGER_SECRET } } : {}),
    dbUrl: withCredentials(databaseUrl('gateway', 'pooled', env), DATA_DB_ROLE, e.DATA_API_DB_PASSWORD),
    ...(e.QUERY_DB_PASSWORD ? { queryDbUrl: withCredentials(databaseUrl('gateway', 'pooled', env), 'igw_query_app', e.QUERY_DB_PASSWORD) } : {}),
  };
}
