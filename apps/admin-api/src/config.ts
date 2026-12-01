import { z } from 'zod';
import { databaseUrl, parseEncryptionKey, parsePepper, withCredentials } from '@igw/core';

/** DB login role for admin-api: member of igw_admin only (see scripts/db-app-users.ts). */
export const ADMIN_DB_ROLE = 'igw_admin_app';

export interface AdminConfig {
  port: number;
  /** Origin the admin UI is served from, e.g. http://localhost:5173. The API lives under /api on the same origin. */
  publicOrigin: string;
  /** True when publicOrigin is https: Secure cookies, __Host- prefix, HSTS. */
  secure: boolean;
  /** `resource` is sent on authorize and token requests when set (Neon Auth requires it). */
  oidc: { issuer: URL; clientId: string; clientSecret: string; resource?: string };
  groups: { admin: string; viewer: string };
  /**
   * Where roles come from. "groups": the IdP's groups claim (Keycloak, Entra ID).
   * "emails": allowlists of verified emails, for IdPs that send no groups (Neon Auth).
   */
  roles: { source: 'groups' } | { source: 'emails'; admins: Set<string>; viewers: Set<string> };
  /** AES-256-GCM key for connector passwords (DESIGN 8). */
  encryptionKey: Buffer;
  /** Login for the Explore screen (member of igw_explorer only). Unset: Explore is off. */
  explorerDbUrl?: string;
  /** Cloud only: internal puller service (Vercel binding) and its trigger secret. */
  puller?: { url: string; secret: string };
  sessionIdleSeconds: number;
  sessionMaxSeconds: number;
  trustProxy: boolean;
  dbUrl: string;
  /** HMAC key for API key hashes (ADR-0004). Kept outside the database. */
  pepper: Buffer;
  /** Where products and sheets reach the data API (/v1): the public origin in the cloud, :8000 locally. */
  dataApiUrl: string;
  /** Google service account the puller reads sheets as (not secret): shown so admins can share sheets with it. */
  googleServiceAccountEmail: string | null;
}

const isLocalHost = (u: URL) => u.hostname === 'localhost' || u.hostname === '127.0.0.1';

const schema = z.object({
  ADMIN_API_PORT: z.coerce.number().int().min(1).max(65535).default(8001),
  ADMIN_ALLOWED_ORIGIN: z.url().default('http://localhost:5173'),
  OIDC_ISSUER_URL: z.url(),
  OIDC_CLIENT_ID: z.string().min(1),
  OIDC_CLIENT_SECRET: z.string().min(1),
  ADMIN_API_DB_PASSWORD: z.string().min(24, 'ADMIN_API_DB_PASSWORD must be at least 24 characters'),
  ADMIN_GROUP: z.string().min(1).default('igw-admins'),
  VIEWER_GROUP: z.string().min(1).default('igw-viewers'),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(1).max(240).default(30),
  SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(24).default(8),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  API_KEY_PEPPER: z.string().min(1, 'API_KEY_PEPPER is required'),
  CONNECTOR_ENCRYPTION_KEY: z.string().min(1, 'CONNECTOR_ENCRYPTION_KEY is required'),
  OIDC_RESOURCE: z.url().optional(),
  ROLE_SOURCE: z.enum(['groups', 'emails']).default('groups'),
  ROLE_ADMIN_EMAILS: z.string().default(''),
  ROLE_VIEWER_EMAILS: z.string().default(''),
  EXPLORER_DB_PASSWORD: z.string().min(24).optional(),
  PULLER_URL: z.url().optional(),
  PULLER_TRIGGER_SECRET: z.string().min(32).optional(),
  DATA_API_PUBLIC_URL: z.url().optional(),
  GOOGLE_SERVICE_ACCOUNT_EMAIL: z.email().optional(),
});

const emailList = (s: string) => new Set(s.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean));

export function loadConfig(env: Record<string, string | undefined> = process.env): AdminConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Names and reasons only, never values.
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`admin-api configuration invalid: ${problems}`);
  }
  const e = parsed.data;

  const origin = new URL(e.ADMIN_ALLOWED_ORIGIN);
  if (origin.origin !== e.ADMIN_ALLOWED_ORIGIN.replace(/\/$/, '')) {
    throw new Error('ADMIN_ALLOWED_ORIGIN must be an origin only (scheme://host[:port]), without a path');
  }
  if (origin.protocol !== 'https:' && !isLocalHost(origin)) {
    throw new Error('ADMIN_ALLOWED_ORIGIN must use https unless it is localhost');
  }
  const issuer = new URL(e.OIDC_ISSUER_URL);
  if (issuer.protocol !== 'https:' && !isLocalHost(issuer)) {
    throw new Error('OIDC_ISSUER_URL must use https unless it is localhost');
  }

  const admins = emailList(e.ROLE_ADMIN_EMAILS);
  const viewers = emailList(e.ROLE_VIEWER_EMAILS);
  if (e.ROLE_SOURCE === 'emails' && admins.size === 0) {
    throw new Error('ROLE_SOURCE=emails needs at least one address in ROLE_ADMIN_EMAILS');
  }

  return {
    port: e.ADMIN_API_PORT,
    publicOrigin: origin.origin,
    secure: origin.protocol === 'https:',
    oidc: {
      issuer,
      clientId: e.OIDC_CLIENT_ID,
      clientSecret: e.OIDC_CLIENT_SECRET,
      ...(e.OIDC_RESOURCE ? { resource: e.OIDC_RESOURCE } : {}),
    },
    groups: { admin: e.ADMIN_GROUP, viewer: e.VIEWER_GROUP },
    roles: e.ROLE_SOURCE === 'emails' ? { source: 'emails', admins, viewers } : { source: 'groups' },
    encryptionKey: parseEncryptionKey(e.CONNECTOR_ENCRYPTION_KEY),
    ...(e.EXPLORER_DB_PASSWORD ? { explorerDbUrl: withCredentials(databaseUrl('gateway', 'pooled', env), 'igw_explorer_app', e.EXPLORER_DB_PASSWORD) } : {}),
    ...(e.PULLER_URL && e.PULLER_TRIGGER_SECRET ? { puller: { url: e.PULLER_URL, secret: e.PULLER_TRIGGER_SECRET } } : {}),
    sessionIdleSeconds: e.SESSION_IDLE_MINUTES * 60,
    sessionMaxSeconds: e.SESSION_MAX_HOURS * 3600,
    trustProxy: e.TRUST_PROXY === 'true',
    pepper: parsePepper(e.API_KEY_PEPPER),
    dataApiUrl: e.DATA_API_PUBLIC_URL ?? (origin.protocol === 'https:' ? origin.origin : 'http://localhost:8000'),
    googleServiceAccountEmail: e.GOOGLE_SERVICE_ACCOUNT_EMAIL ?? null,
    dbUrl: withCredentials(databaseUrl('gateway', 'pooled', env), ADMIN_DB_ROLE, e.ADMIN_API_DB_PASSWORD),
  };
}
