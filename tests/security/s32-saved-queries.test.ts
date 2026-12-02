/**
 * S32, Phase 7 (ADR-0014): saved SQL queries with one API key per query.
 * T3: callers send parameter values only; values are bind parameters with a
 *   fixed cast; unknown parameters are refused; the saved SQL is admin-written.
 * T6/T9: only admins run, save, change or switch off queries; a query key can
 *   run only its own query and no dataset; a dataset key cannot run queries.
 * T10: queries run as igw_query/igw_explorer: curated.* and data.* only,
 *   read-only; data.* copies are not readable by the data API's own role.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SavedQueryError, compileSavedQuery, detectParams, paramValues } from '@igw/core';
import { executeRun } from '../../apps/puller/src/run';
import { call, createProduct, signedIn, startAdmin, type AdminHarness, type Signed } from '../helpers/admin';
import { get, seedProduct, startData, type DataHarness } from '../helpers/data';
import { expectRejected } from '../helpers/db';
import { startPuller, type PullerFixture } from '../helpers/puller';

describe('S32 parameter handling (unit)', () => {
  it('finds :params outside strings, comments, quoted names and ::casts', () => {
    const sql = `SELECT ':not_this', "a:b", x::text, $$ :nope $$ FROM t -- :comment
      /* :block */ WHERE region = :region AND month >= :from AND region <> :region`;
    expect(detectParams(sql)).toEqual(['region', 'from']);
  });

  it('compiles each name to one typed placeholder, and refuses positional $1 and non-SELECT text', () => {
    const { text } = compileSavedQuery('select * from t where a = :a and b > :b and c = :a', [
      { name: 'a', type: 'text' },
      { name: 'b', type: 'date' },
    ]);
    expect(text).toBe('select * from t where a = $1::text and b > $2::date and c = $1::text');
    expect(() => compileSavedQuery('select $1', [])).toThrow(SavedQueryError);
    expect(() => compileSavedQuery('delete from t', [])).toThrow(SavedQueryError);
    expect(() => compileSavedQuery('select :x', [])).toThrow(/no type/);
  });

  it('checks every value against its type and requires every parameter', () => {
    const p = [{ name: 'n', type: 'integer' as const }, { name: 'd', type: 'date' as const }];
    expect(paramValues(p, { n: '5', d: '2025-01-31' })).toEqual(['5', '2025-01-31']);
    expect(() => paramValues(p, { n: '5 OR 1=1', d: '2025-01-31' })).toThrow(SavedQueryError);
    expect(() => paramValues(p, { n: '5' })).toThrow(/Missing/);
  });
});

describe('S32 saved queries end to end', () => {
  let h: AdminHarness;
  let d: DataHarness;
  let admin: Signed;
  let viewer: Signed;
  const code = `q_${Date.now().toString(36)}`;
  let productId: string;
  let key: string;
  const sql = `SELECT region, sum(total_amount_idr) AS revenue FROM curated.sales_summary
               WHERE month >= :from_date AND region <> :skip_region GROUP BY region ORDER BY region`;
  const params = [{ name: 'from_date', type: 'date', sample: '2025-01-01' }, { name: 'skip_region', type: 'text', sample: 'none' }];

  beforeAll(async () => {
    h = await startAdmin();
    d = await startData();
    admin = await signedIn(h, 'admin1');
    viewer = await signedIn(h, 'viewer1');
  }, 60_000);
  afterAll(async () => {
    await d.close();
    await h.close();
  });

  it('viewers cannot run or save; admins can run with sample values', async () => {
    expect((await call(h, viewer, 'POST', '/api/queries/run', { sql, params })).statusCode).toBe(403);
    expect((await call(h, viewer, 'POST', '/api/queries', { name: 'x', sql, params })).statusCode).toBe(403);
    const run = await call(h, admin, 'POST', '/api/queries/run', { sql, params });
    expect(run.statusCode, run.body).toBe(200);
    expect(run.json<{ columns: string[]; rows: unknown[] }>().columns).toEqual(['region', 'revenue']);
  });

  it('a query that reads admin tables, writes, or uses an untyped parameter cannot be saved', async () => {
    for (const bad of ['SELECT * FROM public.api_keys', 'SELECT * FROM saved_queries', 'DELETE FROM curated.sales_summary', 'SELECT :x']) {
      const res = await call(h, admin, 'POST', '/api/queries', { name: `bad ${bad.slice(0, 10)}`, sql: bad, params: [] });
      expect(res.statusCode, bad).toBe(400);
    }
  });

  it('saving creates a hidden query client with only read:query.<code>, audited', async () => {
    const res = await call(h, admin, 'POST', '/api/queries', { name: 'Revenue by region', code, description: 'Synthetic', sql, params });
    expect(res.statusCode, res.body).toBe(201);
    const q = res.json<{ code: string; product_id: string; params: unknown; columns: string[] }>();
    expect(q).toMatchObject({ code, params: [{ name: 'from_date', type: 'date' }, { name: 'skip_region', type: 'text' }], columns: ['region', 'revenue'] });
    productId = q.product_id;
    const scopes = await h.owner.query<{ scope: string }>('SELECT scope FROM product_scopes WHERE product_id = $1', [productId]);
    expect(scopes.rows).toEqual([{ scope: `read:query.${code}` }]);
    const list = await call(h, admin, 'GET', '/api/products');
    expect(list.json<{ id: string }[]>().some((p) => p.id === productId)).toBe(false);
    const audit = await h.owner.query(`SELECT 1 FROM audit_events WHERE action = 'query.create' AND target_id = $1 AND actor_id = 'admin1'`, [code]);
    expect(audit.rowCount).toBe(1);
    const k = await call(h, admin, 'POST', `/api/products/${productId}/keys`, { label: 'dashboard' });
    expect(k.statusCode).toBe(201);
    key = k.json<{ key: string }>().key;
  });

  it('the key runs exactly the saved query with typed values; paging follows next', async () => {
    const res = await get(d, `/v1/queries/${code}?from_date=2025-01-01&skip_region=Medan&$top=2`, key);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{ columns: string[]; rows: { region: string }[]; next: string | null }>();
    expect(body.columns).toEqual(['region', 'revenue']);
    expect(body.rows).toHaveLength(2);
    expect(body.rows.map((r) => r.region)).not.toContain('Medan');
    expect(body.next).toBe(`/v1/queries/${code}?from_date=2025-01-01&skip_region=Medan&%24top=2&%24skip=2`);
    const rest = await get(d, body.next!, key);
    expect(rest.json<{ rows: unknown[]; next: string | null }>()).toMatchObject({ next: null });
    // A hostile value is just a value: it matches nothing to skip, so all 5 regions come back.
    const hostile = await get(d, `/v1/queries/${code}?from_date=2025-01-01&skip_region=${encodeURIComponent("x' OR 1=1 --")}`, key);
    expect(hostile.statusCode).toBe(200);
    expect(hostile.json<{ rows: unknown[] }>().rows).toHaveLength(5);
  });

  it('bad or missing values, unknown parameters and bad paging are 400; every call is audited', async () => {
    for (const q of [
      'from_date=2025-13-01&skip_region=x',
      'from_date=2025-01-01',
      'from_date=2025-01-01&skip_region=x&sql=select+1',
      'from_date=2025-01-01&skip_region=x&$top=5000',
      'from_date=2025-01-01&skip_region=x&$skip=-1',
    ]) {
      expect((await get(d, `/v1/queries/${code}?${q}`, key)).statusCode, q).toBe(400);
    }
    const audit = await h.owner.query(`SELECT 1 FROM audit_events WHERE action = 'api.request' AND target_type = 'query' AND target_id = $1`, [code]);
    expect(audit.rowCount).toBeGreaterThan(5);
  });

  it('a query key reads no dataset; a dataset key runs no query; other queries are 403 or 404', async () => {
    expect((await get(d, '/v1/datasets/sales_summary', key)).statusCode).toBe(403);
    const datasetKey = (await seedProduct(d, { scopes: ['read:dataset.sales_summary'] })).key;
    expect((await get(d, `/v1/queries/${code}?from_date=2025-01-01&skip_region=x`, datasetKey)).statusCode).toBe(403);
    expect((await get(d, '/v1/queries/does_not_exist', key)).statusCode).toBe(404);
    expect((await get(d, `/v1/queries/${code}`, null)).statusCode).toBe(401);
  });

  it('switching access off needs the typed code; the key then gets 401 at once; on again restores it', async () => {
    expect((await call(h, viewer, 'POST', `/api/queries/${code}/access`, { enabled: false, confirm_code: code })).statusCode).toBe(403);
    expect((await call(h, admin, 'POST', `/api/queries/${code}/access`, { enabled: false, confirm_code: 'wrong' })).statusCode).toBe(400);
    expect((await call(h, admin, 'POST', `/api/queries/${code}/access`, { enabled: false, confirm_code: code })).statusCode).toBe(200);
    expect((await get(d, `/v1/queries/${code}?from_date=2025-01-01&skip_region=x`, key)).statusCode).toBe(401);
    expect((await call(h, admin, 'POST', `/api/queries/${code}/access`, { enabled: true })).statusCode).toBe(200);
    expect((await get(d, `/v1/queries/${code}?from_date=2025-01-01&skip_region=x`, key)).statusCode).toBe(200);
  });

  it('changing the SQL keeps the code and key; the next call returns the new result', async () => {
    const res = await call(h, admin, 'PUT', `/api/queries/${code}`, {
      name: 'Revenue by region', sql: 'SELECT count(*)::int AS n FROM curated.sales_summary WHERE month >= :from_date', params: [{ name: 'from_date', type: 'date', sample: '2025-01-01' }],
    });
    expect(res.statusCode, res.body).toBe(200);
    const r = await get(d, `/v1/queries/${code}?from_date=2025-01-01`, key);
    const truth = await h.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM curated.sales_summary WHERE month >= '2025-01-01'`);
    expect(r.json<{ rows: unknown[] }>().rows).toEqual([{ n: truth.rows[0]!.n }]);
  });
});

describe('S32 data.* tables for queries', () => {
  let h: AdminHarness;
  let admin: Signed;
  let f: PullerFixture;

  beforeAll(async () => {
    h = await startAdmin();
    admin = await signedIn(h, 'admin1');
    f = await startPuller(h.owner, h.config.encryptionKey);
  }, 60_000);
  afterAll(async () => {
    await f.close();
    await h.close();
  });

  it('a pull refreshes data.<table> with all columns; queries can read it; the data API role cannot', async () => {
    const p = await createProduct(h, admin);
    const c = await call(h, admin, 'PUT', `/api/products/${p.id}/connector`, {
      host: f.conn.host, port: f.conn.port, database: f.conn.database, ssl: f.conn.ssl, username: f.reader.username, password: f.reader.password, tables: ['orders'],
    });
    const connectorId = c.json<{ id: string }>().id;
    const run = await call(h, admin, 'POST', `/api/connectors/${connectorId}/run`);
    await h.owner.query(`UPDATE connector_runs SET status = 'running' WHERE id = $1`, [run.json<{ id: string }>().id]);
    expect(await executeRun(f.deps, run.json<{ id: string }>().id, connectorId)).toBe('succeeded');

    const tables = await call(h, admin, 'GET', '/api/query-tables');
    const t = tables.json<{ sql_name: string; label: string; source: string; columns: { name: string }[] }[]>().find((x) => x.source.endsWith(p.name))!;
    expect(t.label).toBe('orders');
    expect(t.columns.map((x) => x.name)).toEqual(['order_id', 'created_at', 'region', 'amount']);
    const q = await call(h, admin, 'POST', '/api/queries/run', { sql: `SELECT region, sum(amount) AS total FROM ${t.sql_name} GROUP BY region ORDER BY region`, params: [] });
    expect(q.statusCode, q.body).toBe(200);
    expect(q.json<{ rows: unknown[] }>().rows).toHaveLength(2);

    await h.owner.query('BEGIN');
    try {
      await h.owner.query('SET LOCAL ROLE igw_data');
      await expectRejected(h.owner, `SELECT * FROM ${t.sql_name}`, [], /permission denied/);
      await h.owner.query('RESET ROLE');
      await h.owner.query('SET LOCAL ROLE igw_query');
      expect((await h.owner.query(`SELECT count(*)::int AS n FROM ${t.sql_name}`)).rows[0]).toEqual({ n: 25 });
      await expectRejected(h.owner, `DELETE FROM ${t.sql_name}`, [], /permission denied/);
      await expectRejected(h.owner, 'SELECT * FROM public.api_keys', [], /permission denied/);
    } finally {
      await h.owner.query('ROLLBACK');
    }
  });
});
