/**
 * DESIGN PREVIEW ONLY. An in-browser stand-in for admin-api with sample data,
 * used when the app is built with VITE_DEMO=1 (the Vercel preview). It never
 * talks to a server, holds no real data, and its keys are random strings that
 * work nowhere. It mirrors the real API's rules (two live keys, typed-prefix
 * revoke, allowlisted scopes, rotation grace) so the screens behave honestly.
 * The real build does not include this file.
 */
import type { ApiKeyMeta, AuditEventView, Connector, ConnectorPut, ConnectorRun, Dataset, KeyStatus, LandingTable, NewApiKey, Overview, Product, SheetConnectorPut } from '@igw/core/schemas';
import { ApiError, type ExploreDataset, type ExploreResult, type GatewayApi, type Me, type Role, type ScopeGrant } from './api';

const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const rand = (n: number) => {
  const out: string[] = [];
  const buf = new Uint8Array(n * 2);
  while (out.length < n) {
    crypto.getRandomValues(buf);
    for (const b of buf) if (b < 248 && out.length < n) out.push(B62[b % 62]!);
  }
  return out.join('');
};
const uuid = () => crypto.randomUUID();
const H = 3_600_000;
const D = 24 * H;
const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

interface KeyRow extends ApiKeyMeta {
  product_id: string;
  stored_status: 'active' | 'rotating' | 'revoked';
}
type ProductRow = Omit<Product, 'live_keys' | 'scope_count' | 'next_expiry'>;

const datasets: Dataset[] = [
  {
    name: 'regional_targets',
    scope: 'read:dataset.regional_targets',
    description: 'Yearly revenue target per sales region',
    columns: ['year', 'region', 'target_amount_idr'],
    kind: 'curated', source_landing_table: null, created_by: null, created_at: at(-60 * D),
  },
  {
    name: 'sales_summary',
    scope: 'read:dataset.sales_summary',
    description: 'Monthly order count and revenue per sales region',
    columns: ['month', 'region', 'order_count', 'total_amount_idr'],
    kind: 'curated', source_landing_table: null, created_by: null, created_at: at(-60 * D),
  },
];

const isSheet = (b: ConnectorPut | SheetConnectorPut): b is SheetConnectorPut => 'kind' in b && b.kind === 'google_sheet';

/** A pulled table the preview can publish (synthetic). */
const demoLanding: LandingTable[] = [
  {
    landing_table: 'field_sales__orders', product_id: 'demo', product_name: 'Field Sales', source_table: 'orders', row_count: 60,
    loaded_at: at(-2 * H), published_as: [],
    columns: [
      { name: 'order_id', type: 'uuid', kind: 'text', allowed_kinds: ['text'] },
      { name: 'created_at', type: 'timestamp with time zone', kind: 'timestamp', allowed_kinds: ['timestamp', 'text'] },
      { name: 'region', type: 'text', kind: 'text', allowed_kinds: ['text', 'integer', 'numeric', 'date', 'timestamp', 'boolean'] },
      { name: 'amount', type: 'numeric(14,2)', kind: 'numeric', allowed_kinds: ['numeric', 'text'] },
      { name: 'raw_payload', type: 'jsonb', kind: null, allowed_kinds: [] },
    ],
  },
];
const demoOrders = REGIONS_FOR_ORDERS().flatMap((region, r) =>
  Array.from({ length: 12 }, (_, i) => ({
    order_id: crypto.randomUUID(),
    created_at: new Date(Date.UTC(2025, i, 1 + r)).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    region,
    amount: String((120_000 + r * 15_000 + i * 2_500).toFixed(2)),
  })),
);
function REGIONS_FOR_ORDERS() {
  return ['Jakarta', 'Surabaya', 'Bandung', 'Medan', 'Makassar'];
}

const exploreDefs: ExploreDataset[] = [
  {
    name: 'regional_targets',
    description: 'Yearly revenue target per sales region',
    columns: [{ name: 'year', type: 'integer' }, { name: 'region', type: 'text' }, { name: 'target_amount_idr', type: 'numeric' }],
  },
  {
    name: 'sales_summary',
    description: 'Monthly order count and revenue per sales region',
    columns: [
      { name: 'month', type: 'month' }, { name: 'region', type: 'text' },
      { name: 'order_count', type: 'integer' }, { name: 'total_amount_idr', type: 'numeric' },
    ],
  },
];

/** Sample rows for the preview's Explore screen: deterministic, synthetic. */
const REGIONS = ['Jakarta', 'Surabaya', 'Bandung', 'Medan', 'Makassar'];
const sampleRows: Record<string, Record<string, string | number>[]> = {
  sales_summary: REGIONS.flatMap((region, r) =>
    Array.from({ length: 12 }, (_, m) => {
      const orders = 40 + ((r * 17 + m * 11) % 37);
      return { month: `2025-${String(m + 1).padStart(2, '0')}`, region, order_count: orders, total_amount_idr: orders * (180_000 + r * 25_000) };
    }),
  ),
  regional_targets: REGIONS.flatMap((region, r) => [2025, 2026].map((year) => ({ year, region, target_amount_idr: (9 + r) * 1e8 + (year - 2025) * 5e7 }))),
};

/** In-browser version of the structured query rules (preview only; the real rules live in packages/core). */
function demoQuery(name: string, p: Record<string, string>): ExploreResult {
  const def = exploreDefs.find((d) => d.name === name);
  if (!def) throw new ApiError(404, 'not_found', 'Not found.');
  const cols = def.columns.map((c) => c.name);
  let rows = [...(sampleRows[name] ?? [])];
  const groupBy = p['group_by']?.split(',').filter(Boolean) ?? [];
  const metrics: { fn: string; col: string }[] = [];
  for (const [k, v] of Object.entries(p)) {
    const f = /^f\.(\w+)(?:\.(gte|lte))?$/.exec(k);
    if (f) {
      if (!cols.includes(f[1]!)) throw new ApiError(400, 'bad_request', `Unknown column in filter: ${f[1]!}`);
      const c = f[1]!;
      const values = v.split(',').map((s) => s.trim());
      rows = rows.filter((r) => {
        const x = r[c]!;
        if (!f[2]) return values.includes(String(x));
        return f[2] === 'gte' ? String(x) >= v || Number(x) >= Number(v) : String(x) <= v || Number(x) <= Number(v);
      });
    } else if (['sum', 'avg', 'min', 'max'].includes(k)) {
      for (const col of v.split(',')) metrics.push({ fn: k, col });
    }
  }
  const aggregate = groupBy.length > 0 || metrics.length > 0 || p['count'] === '1';
  const api_path = `/v1/datasets/${name}${Object.keys(p).length ? `?${new URLSearchParams(p).toString()}` : ''}`;
  if (!aggregate) return { dataset: name, mode: 'rows', columns: cols, rows: rows.slice(0, 100), api_path };
  const groups = new Map<string, Record<string, string | number>[]>();
  for (const r of rows) {
    const key = groupBy.map((g) => String(r[g])).join('|');
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const outCols = [...groupBy, ...metrics.map((m) => `${m.fn}_${m.col}`), ...(p['count'] === '1' ? ['row_count'] : [])];
  let out = [...groups.values()].map((g) => {
    const o: Record<string, unknown> = {};
    for (const d of groupBy) o[d] = g[0]![d];
    for (const m of metrics) {
      const xs = g.map((r) => Number(r[m.col]));
      const v = m.fn === 'sum' ? xs.reduce((a, b) => a + b, 0) : m.fn === 'avg' ? xs.reduce((a, b) => a + b, 0) / xs.length : m.fn === 'min' ? Math.min(...xs) : Math.max(...xs);
      o[`${m.fn}_${m.col}`] = String(Math.round(v * 100) / 100);
    }
    if (p['count'] === '1') o['row_count'] = g.length;
    return o;
  });
  const ob = p['order_by'];
  if (ob) {
    const c = ob.replace(/^-/, '');
    const dir = ob.startsWith('-') ? -1 : 1;
    const num = (x: unknown) => Number(x);
    out = out.sort((a, b) => (Number.isNaN(num(a[c])) ? String(a[c]).localeCompare(String(b[c])) : num(a[c]) - num(b[c])) * dir);
  }
  return { dataset: name, mode: 'aggregate', columns: outCols, rows: out.slice(0, Number(p['limit'] ?? 1000)), api_path };
}

function seed() {
  const P = {
    field: uuid(),
    partner: uuid(),
    finance: uuid(),
    warehouse: uuid(),
    kiosk: uuid(),
    loyalty: uuid(),
  };
  const product = (id: string, name: string, environment: 'dev' | 'prod', owner: string, description: string, createdDaysAgo: number, extra: Partial<ProductRow> = {}): ProductRow => ({
    id, name, environment, owner_email: owner, description, rate_limit_per_min: 60, created_by: 'admin1',
    created_at: at(-createdDaysAgo * D), disabled_at: null, ...extra,
  });
  const products: ProductRow[] = [
    product(P.field, 'Field Sales App', 'prod', 'rina.wijaya@example.com', 'Order capture for the field sales team in Java and Sumatra', 140),
    product(P.partner, 'Partner Portal', 'prod', 'dimas.pratama@example.com', 'Distributor self-service: targets and monthly sales', 96, { rate_limit_per_min: 120 }),
    product(P.finance, 'Finance Reconciler', 'dev', 'sari.lestari@example.com', 'Nightly reconciliation of order totals against the ledger', 81),
    product(P.kiosk, 'Store Kiosk', 'prod', 'budi.santoso@example.com', 'In-store screens showing regional progress', 63),
    product(P.warehouse, 'Warehouse Scanner', 'dev', 'ayu.kurniawan@example.com', 'Handheld scanners, pilot in the Surabaya warehouse', 6),
    product(P.loyalty, 'Loyalty Service', 'dev', 'hendra.gunawan@example.com', 'Paused while the loyalty programme is redesigned', 120, { disabled_at: at(-12 * D) }),
  ];
  const key = (product_id: string, env: 'dev' | 'prod', label: string, createdAgo: number, expiresIn: number, status: KeyRow['stored_status'], extra: Partial<KeyRow> = {}): KeyRow => ({
    id: uuid(), product_id, prefix: `igw_${env}_${rand(12)}`, label, status, stored_status: status,
    created_by: 'admin1', created_at: at(-createdAgo), expires_at: at(expiresIn), last_used_at: null,
    revoked_by: null, revoked_at: null, revoke_reason: null, ...extra,
  });
  const keys: KeyRow[] = [
    key(P.field, 'prod', 'production app', 52 * D, 38 * D, 'active', { last_used_at: at(-4 * 60_000) }),
    key(P.partner, 'prod', 'portal backend', 86 * D, 18 * H, 'rotating', { last_used_at: at(-26 * 60_000) }),
    key(P.partner, 'prod', 'portal backend', 2 * H, 60 * D - 2 * H, 'active', { last_used_at: at(-90_000) }),
    key(P.finance, 'dev', 'nightly job', 81 * D, 9 * D, 'active', { last_used_at: at(-14 * H) }),
    key(P.kiosk, 'prod', 'kiosk fleet', 63 * D, 27 * D, 'revoked', {
      revoked_by: 'admin2', revoked_at: at(-21 * D), revoke_reason: 'Key found in a public screenshot', last_used_at: at(-21 * D - H),
    }),
    key(P.kiosk, 'prod', 'kiosk fleet', 21 * D, 69 * D, 'active', { created_by: 'admin2', last_used_at: at(-2 * 60_000) }),
    key(P.loyalty, 'dev', 'test client', 120 * D, -30 * D, 'active'),
  ];
  const scopes: (ScopeGrant & { product_id: string })[] = [
    { product_id: P.field, scope: 'read:dataset.sales_summary', granted_by: 'admin1', granted_at: at(-140 * D) },
    { product_id: P.partner, scope: 'read:dataset.regional_targets', granted_by: 'admin1', granted_at: at(-96 * D) },
    { product_id: P.partner, scope: 'read:dataset.sales_summary', granted_by: 'admin1', granted_at: at(-96 * D) },
    { product_id: P.finance, scope: 'read:dataset.sales_summary', granted_by: 'admin1', granted_at: at(-80 * D) },
    { product_id: P.kiosk, scope: 'read:dataset.regional_targets', granted_by: 'admin2', granted_at: at(-60 * D) },
  ];
  const k = (i: number) => keys[i]!;
  let seq = 1000;
  const ev = (ago: number, actor: string, action: string, target_type: string, target_id: string, details: Record<string, unknown>): AuditEventView => ({
    id: String(seq++), at: at(-ago), actor_type: 'admin', actor_id: actor, action, target_type, target_id, ip: '10.20.4.17', details,
  });
  const audit: AuditEventView[] = [
    ev(140 * D, 'admin1', 'product.create', 'product', P.field, { product_id: P.field, name: 'Field Sales App', environment: 'prod' }),
    ev(96 * D, 'admin1', 'product.create', 'product', P.partner, { product_id: P.partner, name: 'Partner Portal', environment: 'prod' }),
    ev(81 * D, 'admin1', 'key.create', 'api_key', k(3).id, { product_id: P.finance, prefix: k(3).prefix }),
    ev(52 * D, 'admin1', 'key.create', 'api_key', k(0).id, { product_id: P.field, prefix: k(0).prefix }),
    ev(21 * D, 'admin2', 'key.revoke', 'api_key', k(4).id, { product_id: P.kiosk, prefix: k(4).prefix, reason: 'Key found in a public screenshot' }),
    ev(21 * D - H, 'admin2', 'key.create', 'api_key', k(5).id, { product_id: P.kiosk, prefix: k(5).prefix }),
    ev(12 * D, 'admin1', 'product.update', 'product', P.loyalty, { product_id: P.loyalty, changed: { disabled: { before: false, after: true } } }),
    ev(6 * D, 'admin1', 'product.create', 'product', P.warehouse, { product_id: P.warehouse, name: 'Warehouse Scanner', environment: 'dev' }),
    ev(2 * H, 'admin1', 'key.rotate', 'api_key', k(1).id, { product_id: P.partner, old_prefix: k(1).prefix, new_prefix: k(2).prefix, grace_hours: 24 }),
  ].reverse();
  const connectorId = uuid();
  const connectors: Connector[] = [
    {
      id: connectorId, product_id: P.field, host: 'fieldsales-db.example.internal', port: 5432, database: 'product_a',
      username: 'product_a_reader', password_set: true, tables: ['orders'], schedule_minutes: 60, enabled: true, ssl: true, updated_at: at(-9 * D),
      kind: 'postgres', spreadsheet_id: null, sheet_tabs: null, hook: null,
    },
  ];
  const run = (ago: number, status: ConnectorRun['status'], rows: number, error: string | null = null): ConnectorRun => ({
    id: uuid(), status, requested_by: 'schedule', started_at: at(-ago), finished_at: at(-ago + 4000), rows_copied: rows,
    tables_copied: status === 'succeeded' ? [{ table: 'orders', landing_table: 'field_sales_app__orders', rows }] : [], error_message: error,
  });
  const runs: Record<string, ConnectorRun[]> = {
    [connectorId]: [run(20 * 60_000, 'succeeded', 512), run(80 * 60_000, 'succeeded', 509), run(140 * 60_000, 'failed', 0, 'Copy failed: connection timed out'), run(200 * 60_000, 'succeeded', 503)],
  };
  return { products, keys, scopes, audit, connectors, runs };
}

export function createDemoApi(): GatewayApi & { setRole(role: Role): void; role: Role } {
  const db = seed();
  let role: Role = 'admin';
  let seq = 5000;
  const delay = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), 120));

  const effective = (k: KeyRow): KeyStatus =>
    k.stored_status === 'revoked' ? 'revoked' : new Date(k.expires_at).getTime() <= Date.now() ? 'expired' : k.stored_status;
  const live = (k: KeyRow) => k.stored_status !== 'revoked' && new Date(k.expires_at).getTime() > Date.now();
  const meta = (k: KeyRow): ApiKeyMeta => ({
    id: k.id,
    prefix: k.prefix,
    label: k.label,
    status: effective(k),
    created_by: k.created_by,
    created_at: k.created_at,
    expires_at: k.expires_at,
    last_used_at: k.last_used_at,
    revoked_by: k.revoked_by,
    revoked_at: k.revoked_at,
    revoke_reason: k.revoke_reason,
  });
  const grant = (g: ScopeGrant): ScopeGrant => ({ scope: g.scope, granted_by: g.granted_by, granted_at: g.granted_at });
  const view = (p: ProductRow): Product => {
    const liveKeys = db.keys.filter((k) => k.product_id === p.id && live(k));
    const next = liveKeys.map((k) => k.expires_at).sort()[0] ?? null;
    return { ...p, live_keys: liveKeys.length, scope_count: db.scopes.filter((s) => s.product_id === p.id).length, next_expiry: next };
  };
  const find = (id: string) => {
    const p = db.products.find((x) => x.id === id);
    if (!p) throw new ApiError(404, 'not_found', 'Not found');
    return p;
  };
  const admin = () => {
    if (role !== 'admin') throw new ApiError(403, 'forbidden', 'You do not have permission for this action');
  };
  const log = (action: string, target_type: string, target_id: string, details: Record<string, unknown>) =>
    db.audit.unshift({ id: String(seq++), at: at(0), actor_type: 'admin', actor_id: 'admin1', action, target_type, target_id, ip: '10.20.4.17', details });
  const issue = (p: ProductRow, label: string, days: number): NewApiKey => {
    const prefix = `igw_${p.environment}_${rand(12)}`;
    const row: KeyRow = {
      id: uuid(), product_id: p.id, prefix, label, status: 'active', stored_status: 'active', created_by: 'admin1',
      created_at: at(0), expires_at: at(days * D), last_used_at: null, revoked_by: null, revoked_at: null, revoke_reason: null,
    };
    db.keys.unshift(row);
    return { ...meta(row), key: `${prefix}_${rand(43)}` };
  };

  return {
    demo: true,
    get role() {
      return role;
    },
    setRole(r) {
      role = r;
    },
    me: () => delay<Me>({ user: { username: role === 'admin' ? 'admin1' : 'viewer1', email: null }, roles: [role], csrf_token: 'demo', session: { idle_timeout_minutes: 30 } }),
    logout: () => {
      window.location.assign('/signed-out');
      return Promise.resolve();
    },
    overview: () =>
      delay<Overview>({
        products: db.products.length,
        live_keys: db.keys.filter(live).length,
        expiring_soon: db.keys
          .filter((k) => live(k) && new Date(k.expires_at).getTime() < Date.now() + 14 * D)
          .sort((a, b) => a.expires_at.localeCompare(b.expires_at))
          .map((k) => ({ product_id: k.product_id, product_name: find(k.product_id).name, prefix: k.prefix, expires_at: k.expires_at })),
        recent: db.audit.slice(0, 8),
      }),
    products: () => delay([...db.products].sort((a, b) => b.created_at.localeCompare(a.created_at)).map(view)),
    product: async (id) => delay(view(find(id))),
    async createProduct(body) {
      admin();
      const name = body.name.trim();
      const fields: Record<string, string> = {};
      if (!name) fields['name'] = 'Name is required';
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.owner_email)) fields['owner_email'] = 'Enter a valid email';
      if (Object.keys(fields).length) throw new ApiError(400, 'invalid', 'Check the highlighted fields', fields);
      if (db.products.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
        throw new ApiError(409, 'name_taken', 'A product with this name already exists', { name: 'Already taken' });
      }
      const p: ProductRow = {
        id: uuid(), name, owner_email: body.owner_email, environment: body.environment, description: body.description ?? '',
        rate_limit_per_min: 60, created_by: 'admin1', created_at: at(0), disabled_at: null,
      };
      db.products.push(p);
      log('product.create', 'product', p.id, { product_id: p.id, name, environment: p.environment });
      return delay(view(p));
    },
    async updateProduct(id, body) {
      admin();
      const p = find(id);
      const changed: Record<string, unknown> = {};
      if (body.disabled !== undefined) {
        changed['disabled'] = { before: p.disabled_at !== null, after: body.disabled };
        p.disabled_at = body.disabled ? (p.disabled_at ?? at(0)) : null;
      }
      if (body.rate_limit_per_min !== undefined) {
        changed['rate_limit_per_min'] = { before: p.rate_limit_per_min, after: body.rate_limit_per_min };
        p.rate_limit_per_min = body.rate_limit_per_min;
      }
      if (body.owner_email !== undefined) p.owner_email = body.owner_email;
      if (body.description !== undefined) p.description = body.description;
      log('product.update', 'product', id, { product_id: id, changed });
      return delay(view(p));
    },
    keys: (productId) => delay(db.keys.filter((k) => k.product_id === productId).map(meta)),
    async createKey(productId, body) {
      admin();
      const p = find(productId);
      if (p.disabled_at) throw new ApiError(409, 'product_disabled', 'This product is disabled. Enable it before issuing keys');
      if (db.keys.filter((k) => k.product_id === productId && live(k)).length >= 2) {
        throw new ApiError(409, 'key_limit', 'A product can have at most 2 active keys. Revoke one first');
      }
      const k = issue(p, body.label ?? '', body.expires_in_days ?? 90);
      log('key.create', 'api_key', k.id, { product_id: productId, prefix: k.prefix });
      return delay(k);
    },
    async rotateKey(keyId, body) {
      admin();
      const old = db.keys.find((k) => k.id === keyId);
      if (!old) throw new ApiError(404, 'not_found', 'Not found');
      if (effective(old) !== 'active') throw new ApiError(409, 'not_rotatable', 'Only an active key can be rotated');
      const p = find(old.product_id);
      if (db.keys.filter((k) => k.product_id === p.id && live(k)).length >= 2) {
        throw new ApiError(409, 'key_limit', 'This product already has two active keys. Revoke the other one before rotating');
      }
      old.stored_status = 'rotating';
      old.expires_at = new Date(Math.min(new Date(old.expires_at).getTime(), Date.now() + (body.grace_hours ?? 24) * H)).toISOString();
      const k = issue(p, body.label ?? old.label, body.expires_in_days ?? 90);
      log('key.rotate', 'api_key', keyId, { product_id: p.id, old_prefix: old.prefix, new_prefix: k.prefix, grace_hours: body.grace_hours ?? 24 });
      return delay(k);
    },
    async revokeKey(keyId, body) {
      admin();
      const k = db.keys.find((x) => x.id === keyId);
      if (!k) throw new ApiError(404, 'not_found', 'Not found');
      if (k.stored_status === 'revoked') throw new ApiError(409, 'already_revoked', 'This key is already revoked');
      if (body.confirm_prefix !== k.prefix) throw new ApiError(400, 'prefix_mismatch', 'The prefix you typed does not match this key');
      if (!body.reason.trim()) throw new ApiError(400, 'invalid', 'A reason is required', { reason: 'A reason is required' });
      Object.assign(k, { stored_status: 'revoked', revoked_by: 'admin1', revoked_at: at(0), revoke_reason: body.reason.trim() });
      log('key.revoke', 'api_key', keyId, { product_id: k.product_id, prefix: k.prefix, reason: body.reason.trim() });
      return delay(meta(k));
    },
    scopes: (productId) => delay(db.scopes.filter((s) => s.product_id === productId).map(grant)),
    async setScopes(productId, scopes) {
      admin();
      find(productId);
      const allowed = new Set(datasets.map((d) => d.scope));
      const unknown = scopes.filter((s) => !allowed.has(s));
      if (unknown.length) throw new ApiError(400, 'unknown_scope', `Not on the dataset allowlist: ${unknown.join(', ')}`);
      const before = db.scopes.filter((s) => s.product_id === productId).map((s) => s.scope);
      const added = scopes.filter((s) => !before.includes(s));
      const removed = before.filter((s) => !scopes.includes(s));
      db.scopes = db.scopes.filter((s) => s.product_id !== productId || scopes.includes(s.scope));
      for (const scope of added) db.scopes.push({ product_id: productId, scope, granted_by: 'admin1', granted_at: at(0) });
      if (added.length || removed.length) log('scope.update', 'product', productId, { product_id: productId, added, removed });
      return delay(db.scopes.filter((s) => s.product_id === productId).map(grant).sort((a, b) => a.scope.localeCompare(b.scope)));
    },
    connector: (productId) => delay(db.connectors.find((c) => c.product_id === productId) ?? null),
    async saveConnector(productId, body) {
      admin();
      find(productId);
      const existing = db.connectors.find((c) => c.product_id === productId);
      if (isSheet(body)) {
        const id = /\/d\/([A-Za-z0-9_-]{20,100})/.exec(body.spreadsheet)?.[1] ?? (/^[A-Za-z0-9_-]{20,100}$/.test(body.spreadsheet) ? body.spreadsheet : null);
        if (!id) throw new ApiError(400, 'invalid', 'Check the highlighted fields.', { spreadsheet: 'Paste the sheet link' });
        const tabs = body.tabs.map((tab) => ({ tab, table: tab.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'sheet' }));
        const sheet: Connector = {
          id: existing?.id ?? uuid(), product_id: productId, kind: 'google_sheet', host: null, port: null, database: null, username: null,
          password_set: false, tables: tabs.map((t) => t.table), spreadsheet_id: id, sheet_tabs: tabs, hook: existing?.hook ?? null,
          schedule_minutes: body.schedule_minutes ?? null, enabled: body.enabled ?? false, ssl: true, updated_at: at(0),
        };
        db.connectors = [...db.connectors.filter((c) => c.product_id !== productId), sheet];
        log(existing ? 'connector.update' : 'connector.create', 'connector', sheet.id, { product_id: productId });
        return delay(sheet);
      }
      if (!existing?.password_set && !body.password) throw new ApiError(400, 'invalid', 'A password is required for a new connector', { password: 'Required' });
      const next: Connector = {
        id: existing?.id ?? uuid(), product_id: productId, host: body.host, port: body.port ?? 5432, database: body.database,
        username: body.username, password_set: true, tables: body.tables, schedule_minutes: body.schedule_minutes ?? null,
        enabled: body.enabled ?? false, ssl: body.ssl ?? true, updated_at: at(0),
        kind: 'postgres', spreadsheet_id: null, sheet_tabs: null, hook: null,
      };
      db.connectors = [...db.connectors.filter((c) => c.product_id !== productId), next];
      log(existing ? 'connector.update' : 'connector.create', 'connector', next.id, { product_id: productId, password_changed: Boolean(body.password) });
      return delay(next);
    },
    async createChangeHook(connectorId) {
      admin();
      const c = db.connectors.find((x) => x.id === connectorId && x.kind === 'google_sheet');
      if (!c) throw new ApiError(404, 'not_found', 'Change signals are only for Google Sheet connectors.');
      const prefix = `igw_hook_${rand(12)}`;
      c.hook = { prefix, created_at: at(0), created_by: 'admin1' };
      log('connector.hook_create', 'connector', connectorId, { product_id: c.product_id, prefix });
      return delay({ prefix, token: `${prefix}_${rand(43)}`, url: 'https://gateway.example.invalid/v1/hooks/sheet-change', service_account_email: 'igw-reader@example-project.iam.gserviceaccount.com' });
    },
    async revokeChangeHook(connectorId) {
      admin();
      const c = db.connectors.find((x) => x.id === connectorId);
      if (!c?.hook) throw new ApiError(404, 'not_found', 'No change signal to revoke.');
      const prefix = c.hook.prefix;
      c.hook = null;
      log('connector.hook_revoke', 'connector', connectorId, { product_id: c.product_id, prefix });
      return delay({ revoked: prefix });
    },
    serviceAccount: () => delay({ email: 'igw-reader@example-project.iam.gserviceaccount.com' }),
    async runConnector(connectorId) {
      admin();
      const c = db.connectors.find((x) => x.id === connectorId);
      if (!c) throw new ApiError(404, 'not_found', 'Not found');
      const list = (db.runs[connectorId] ??= []);
      if (list.some((r) => r.status === 'queued' || r.status === 'running')) throw new ApiError(409, 'run_pending', 'A run is already queued or running');
      const r: ConnectorRun = { id: uuid(), status: 'queued', requested_by: 'admin1', started_at: at(0), finished_at: null, rows_copied: 0, tables_copied: [], error_message: null };
      list.unshift(r);
      log('connector.run_requested', 'connector', connectorId, { product_id: c.product_id });
      // Simulated puller (preview only): picks the run up, then finishes it.
      setTimeout(() => (r.status = 'running'), 1500);
      setTimeout(() => {
        const slug = find(c.product_id).name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
        Object.assign(r, {
          status: 'succeeded', finished_at: at(0), rows_copied: 500 + Math.floor(Math.random() * 20),
          tables_copied: c.tables.map((t) => ({ table: t, landing_table: `${slug}__${t}`, rows: 500 })),
        });
      }, 4000);
      return delay(r);
    },
    connectorRuns: (connectorId) => delay(db.runs[connectorId] ?? []),
    datasets: () => delay(datasets),
    exploreDatasets: () => delay(exploreDefs),
    exploreQuery: (dataset, params) => delay(demoQuery(dataset, params)),
    landingTables: () => delay(demoLanding),
    // Queries need a database, so the preview only lists tables and explains.
    queryTables: () =>
      delay(
        demoLanding.map((t) => ({
          sql_name: `data.${t.landing_table}`, label: t.source_table, source: `Database · ${t.product_name}`, row_count: t.row_count,
          loaded_at: t.loaded_at, columns: t.columns.map((c) => ({ name: c.name, type: c.type })), ready: true, connector_id: null,
        })),
      ),
    runQuery: () => Promise.reject(new ApiError(501, 'demo', 'The design preview has no database, so queries cannot run here.')),
    savedQueries: () => delay([]),
    savedQuery: () => Promise.reject(new ApiError(404, 'not_found', 'Not found')),
    createQuery: () => Promise.reject(new ApiError(501, 'demo', 'The design preview cannot save queries.')),
    updateQuery: () => Promise.reject(new ApiError(501, 'demo', 'The design preview cannot save queries.')),
    setQueryAccess: () => Promise.reject(new ApiError(501, 'demo', 'The design preview cannot change queries.')),
    async publishDataset(body) {
      admin();
      const t = demoLanding.find((x) => x.landing_table === body.landing_table);
      if (!t) throw new ApiError(400, 'invalid', 'Check the highlighted fields.', { landing_table: 'Pick a pulled table' });
      if (!/^[a-z][a-z0-9_]{2,62}$/.test(body.name)) throw new ApiError(400, 'invalid', 'Check the highlighted fields.', { name: 'Lower-case letters, digits and _' });
      if (datasets.some((d) => d.name === body.name)) throw new ApiError(400, 'invalid', 'Check the highlighted fields.', { name: 'A dataset with this name already exists' });
      const cols = t.columns.filter((c) => c.kind && body.columns.includes(c.name));
      datasets.push({
        name: body.name, scope: `read:dataset.${body.name}`, description: body.description, columns: cols.map((c) => c.name),
        kind: 'published', source_landing_table: t.landing_table, created_by: 'admin1', created_at: at(0),
      });
      datasets.sort((a, b) => a.name.localeCompare(b.name));
      exploreDefs.push({ name: body.name, description: body.description, kind: 'published', columns: cols.map((c) => ({ name: c.name, type: c.kind as 'text' })) });
      sampleRows[body.name] = demoOrders.map((o) => Object.fromEntries(cols.map((c) => [c.name, o[c.name as keyof typeof o]])));
      t.published_as.push(body.name);
      log('dataset.publish', 'dataset', body.name, { landing_table: t.landing_table, columns: body.columns });
      return delay({ name: body.name });
    },
    async unpublishDataset(name, confirmName) {
      admin();
      const i = datasets.findIndex((d) => d.name === name && d.kind === 'published');
      if (i < 0 || confirmName !== name) throw new ApiError(400, 'invalid', 'Type the dataset name to confirm');
      datasets.splice(i, 1);
      const e = exploreDefs.findIndex((d) => d.name === name);
      if (e >= 0) exploreDefs.splice(e, 1);
      for (const t of demoLanding) t.published_as = t.published_as.filter((x) => x !== name);
      const before = db.scopes.length;
      db.scopes = db.scopes.filter((s) => s.scope !== `read:dataset.${name}`);
      log('dataset.unpublish', 'dataset', name, {});
      return delay({ name, revoked_from_products: before - db.scopes.length });
    },
    exploreSql: () =>
      Promise.reject(new ApiError(501, 'demo', 'The design preview has no database, so SQL cannot run here. The query builder works on sample rows.')),
    audit: (productId) => delay(productId ? db.audit.filter((e) => e.details['product_id'] === productId) : db.audit),
  };
}
