/**
 * Request and response shapes shared by admin-api (validation) and admin-web
 * (forms and types), ADR-0006. Browser-safe: imports zod only.
 */
import { z } from 'zod';

const printable = /^[^\p{Cc}\p{Cf}]*$/u;
const text = (max: number) => z.string().trim().max(max).regex(printable, 'Contains control characters');

export const ENVIRONMENTS = ['dev', 'prod'] as const;
export const EXPIRY_DAYS = [30, 60, 90] as const;
export const SCOPE_PATTERN = /^read:dataset\.[a-z][a-z0-9_]{0,62}$/;

export const productCreateSchema = z.object({
  name: text(100).min(1, 'Name is required'),
  owner_email: z.email('Enter a valid email').max(320),
  environment: z.enum(ENVIRONMENTS),
  description: text(2000).default(''),
});
export type ProductCreate = z.input<typeof productCreateSchema>;

export const productUpdateSchema = z
  .object({
    owner_email: z.email('Enter a valid email').max(320),
    description: text(2000),
    rate_limit_per_min: z.number().int().min(1).max(10000),
    disabled: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type ProductUpdate = z.input<typeof productUpdateSchema>;

export const keyCreateSchema = z.object({
  label: text(100).default(''),
  expires_in_days: z
    .union([z.literal(30), z.literal(60), z.literal(90)])
    .default(90),
});
export type KeyCreate = z.input<typeof keyCreateSchema>;

export const keyRotateSchema = z.object({
  grace_hours: z.number().int().min(1).max(168).default(24),
  label: text(100).optional(),
  expires_in_days: z.union([z.literal(30), z.literal(60), z.literal(90)]).default(90),
});
export type KeyRotate = z.input<typeof keyRotateSchema>;

export const keyRevokeSchema = z.object({
  confirm_prefix: z.string().max(64),
  reason: text(500).min(1, 'A reason is required'),
});
export type KeyRevoke = z.input<typeof keyRevokeSchema>;

export const scopesPutSchema = z.object({
  scopes: z
    .array(z.string().regex(SCOPE_PATTERN, 'Unknown scope format'))
    .max(50)
    .refine((s) => new Set(s).size === s.length, 'Duplicate scope'),
});
export type ScopesPut = z.input<typeof scopesPutSchema>;

// ---- Response shapes -------------------------------------------------------

export type Environment = (typeof ENVIRONMENTS)[number];
export type KeyStatus = 'active' | 'rotating' | 'revoked' | 'expired';

export interface Product {
  id: string;
  name: string;
  owner_email: string;
  environment: Environment;
  description: string;
  rate_limit_per_min: number;
  created_by: string;
  created_at: string;
  disabled_at: string | null;
  live_keys: number;
  scope_count: number;
  next_expiry: string | null;
}

export interface ApiKeyMeta {
  id: string;
  prefix: string;
  label: string;
  status: KeyStatus;
  created_by: string;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_by: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
}

/** Only ever returned by create and rotate. The UI shows it once, then drops it. */
export interface NewApiKey extends ApiKeyMeta {
  key: string;
}

export interface Dataset {
  name: string;
  scope: string;
  description: string;
  columns: string[];
}

export interface AuditEventView {
  id: string;
  at: string;
  actor_type: 'admin' | 'key' | 'system';
  actor_id: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  ip: string | null;
  details: Record<string, unknown>;
}

export interface Overview {
  products: number;
  live_keys: number;
  expiring_soon: { product_id: string; product_name: string; prefix: string; expires_at: string }[];
  recent: AuditEventView[];
}

export interface ApiErrorBody {
  error: { code: string; message: string; request_id: string; fields?: Record<string, string> };
}
