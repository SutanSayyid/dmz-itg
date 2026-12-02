/**
 * Request and response shapes shared by admin-api (validation) and admin-web
 * (forms and types), ADR-0006. Browser-safe: imports zod only.
 */
import { z } from 'zod';
import { PARAM_TYPES, QUERY_CODE } from './saved-query';

export * from './saved-query';

const printable = /^[^\p{Cc}\p{Cf}]*$/u;
const text = (max: number) => z.string().trim().max(max).regex(printable, 'Contains control characters');

export const ENVIRONMENTS = ['dev', 'prod'] as const;
export const EXPIRY_DAYS = [30, 60, 90] as const;
export const SCOPE_PATTERN = /^read:(dataset|query)\.[a-z][a-z0-9_]{0,62}$/;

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
  /** The connected source, if any (Phase 7: products are shown as "Sources"). */
  source_kind?: 'postgres' | 'google_sheet' | null;
  last_pull?: { status: 'queued' | 'running' | 'succeeded' | 'failed'; at: string; rows: number } | null;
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
  /** 'curated': defined in code by a reviewed migration. 'published': chosen by an admin from pulled data. */
  kind: 'curated' | 'published';
  source_landing_table: string | null;
  created_by: string | null;
  created_at: string;
}

/** Publish a pulled landing table as a dataset (Phase 6b, ADR-0012). */
export const datasetPublishSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{2,62}$/, 'Lower-case letters, digits and _; start with a letter; 3-63 characters'),
  description: text(300).min(1, 'Say what the dataset holds'),
  landing_table: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'Pick a pulled table'),
  columns: z
    .array(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/))
    .min(1, 'Pick at least one column')
    .max(100)
    .refine((c) => new Set(c).size === c.length, 'Duplicate column'),
  /** Optional type per column, e.g. a sheet's text column published as numeric. Default: the column's own kind. */
  kinds: z
    .record(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), z.enum(['text', 'integer', 'numeric', 'date', 'timestamp', 'boolean']))
    .optional(),
});
export type DatasetPublish = z.input<typeof datasetPublishSchema>;

export const datasetUnpublishSchema = z.object({
  confirm_name: z.string().max(64),
});
export type DatasetUnpublish = z.input<typeof datasetUnpublishSchema>;

export interface LandingTable {
  landing_table: string;
  product_id: string;
  product_name: string;
  source_table: string;
  row_count: number;
  loaded_at: string;
  /** kind is null when the column type cannot be published (binary, JSON, time of day). */
  columns: { name: string; type: string; kind: string | null; allowed_kinds: string[] }[];
  published_as: string[];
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

// ---- Connectors (US-10, Phase 4) -----------------------------------------

export const TABLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export const connectorPutSchema = z.object({
  host: z
    .string()
    .trim()
    .max(253)
    .regex(/^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/, 'Enter a host name only, without https:// or a port'),
  port: z.number().int().min(1).max(65535).default(5432),
  database: z.string().regex(/^[A-Za-z0-9_-]{1,63}$/, 'Letters, digits, - and _ only'),
  username: z.string().regex(/^[A-Za-z0-9_.-]{1,63}$/, 'Letters, digits, ., - and _ only'),
  /** Write-only. Omit to keep the stored password. */
  password: z.string().min(1).max(200).optional(),
  tables: z
    .array(z.string().regex(TABLE_NAME, 'Lowercase table names only'))
    .min(1, 'List at least one contracted table')
    .max(20)
    .refine((t) => new Set(t).size === t.length, 'Duplicate table'),
  schedule_minutes: z.number().int().min(5).max(1440).nullable().default(null),
  enabled: z.boolean().default(false),
  ssl: z.boolean().default(true),
});
export type ConnectorPut = z.input<typeof connectorPutSchema>;

/** Google spreadsheet id: from a full sheet URL or the bare id. */
export const SPREADSHEET_ID = /^[A-Za-z0-9_-]{20,100}$/;
export function spreadsheetIdFrom(input: string): string | null {
  const s = input.trim();
  const fromUrl = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,100})(?:[/?#]|$)/.exec(s);
  if (fromUrl) return fromUrl[1]!;
  return SPREADSHEET_ID.test(s) ? s : null;
}

/** "Q3 Sales (final)" -> "q3_sales_final": a safe lower-case name for a tab or a header cell. */
export function safeName(label: string, fallback: string): string {
  const s = label
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  if (!s) return fallback;
  return /^[a-z]/.test(s) ? s : `c_${s}`.slice(0, 40);
}

/** A Google Sheet connector (Phase 6c, ADR-0013): read-only via the gateway's service account. */
export const sheetConnectorPutSchema = z.object({
  kind: z.literal('google_sheet'),
  spreadsheet: z
    .string()
    .max(300)
    .transform((s, ctx) => {
      const id = spreadsheetIdFrom(s);
      if (!id) ctx.addIssue({ code: 'custom', message: 'Paste the sheet link (https://docs.google.com/spreadsheets/d/...) or its id' });
      return id ?? '';
    }),
  tabs: z
    .array(text(100).min(1, 'Empty tab name'))
    .min(1, 'List at least one tab')
    .max(20)
    .refine((t) => new Set(t.map((x) => safeName(x, 'tab'))).size === t.length, 'Two tabs map to the same table name'),
  schedule_minutes: z.number().int().min(5).max(1440).nullable().default(null),
  enabled: z.boolean().default(false),
});
export type SheetConnectorPut = z.input<typeof sheetConnectorPutSchema>;

export interface Connector {
  id: string;
  product_id: string;
  kind: 'postgres' | 'google_sheet';
  host: string | null;
  port: number | null;
  database: string | null;
  username: string | null;
  /** The password itself is never returned by any API (S21). */
  password_set: boolean;
  tables: string[];
  spreadsheet_id: string | null;
  sheet_tabs: { tab: string; table: string }[] | null;
  /** Change signal (sheets): only the public part; the token is shown once at creation. */
  hook: { prefix: string; created_at: string; created_by: string } | null;
  schedule_minutes: number | null;
  enabled: boolean;
  ssl: boolean;
  updated_at: string;
}

/** Response when a change hook is created: the token appears here once and never again. */
export interface NewChangeHook {
  prefix: string;
  token: string;
  url: string;
  service_account_email: string | null;
}

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface ConnectorRun {
  id: string;
  status: RunStatus;
  requested_by: string;
  started_at: string;
  finished_at: string | null;
  rows_copied: number;
  tables_copied: { table: string; landing_table: string; rows: number }[];
  error_message: string | null;
}

/** Save (create or update) a query (Phase 7, ADR-0014). Sample values are only used to test-run it. */
export const savedQuerySaveSchema = z.object({
  name: text(120).min(1, 'Give the query a name'),
  code: z.string().regex(QUERY_CODE, 'Lower-case letters, digits and _; start with a letter; 3-63 characters').optional(),
  description: text(500).default(''),
  sql: z.string().min(1, 'Write a query').max(10_000),
  params: z
    .array(z.object({ name: z.string().regex(/^[a-z_][a-z0-9_]{0,40}$/), type: z.enum(PARAM_TYPES), sample: z.string().max(500) }))
    .max(20)
    .default([]),
});
export type SavedQuerySave = z.input<typeof savedQuerySaveSchema>;

/** Run SQL in the editor (admin preview), with sample parameter values. */
export const queryRunSchema = z.object({
  sql: z.string().min(1).max(10_000),
  params: z.array(z.object({ name: z.string().regex(/^[a-z_][a-z0-9_]{0,40}$/), type: z.enum(PARAM_TYPES), sample: z.string().max(500) })).max(20).default([]),
});
export type QueryRun = z.input<typeof queryRunSchema>;

export interface SavedQuery {
  code: string;
  name: string;
  description: string;
  sql_text: string;
  params: { name: string; type: string }[];
  columns: string[];
  product_id: string;
  created_by: string;
  created_at: string;
  updated_by: string;
  updated_at: string;
  live_keys: number;
  last_used_at: string | null;
}

/** A table saved queries can read, for the editor's table browser. */
export interface QueryTable {
  /** What to write in SQL, e.g. data.sheetttt__po_lines or curated.sales_summary */
  sql_name: string;
  /** What people see, e.g. "PO Lines" */
  label: string;
  /** Where it comes from, e.g. "Google Sheet · sheetttt" */
  source: string;
  row_count: number | null;
  loaded_at: string | null;
  columns: { name: string; type: string }[];
  /** False until the first pull after saved queries were turned on (data.* copy missing). */
  ready: boolean;
  /** The pull to run to make it ready (pulled tables only). */
  connector_id: string | null;
}
