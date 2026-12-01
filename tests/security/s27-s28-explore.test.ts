/**
 * Phase 6 Explore (ADR-0011).
 * S27 / T3: structured queries take column names only from the code allowlist
 *   (DATASET_DEFS) and values only as bind parameters; anything else is 400.
 * S28 / T6, T10: raw SQL is admin-only and runs as igw_explorer: read-only,
 *   one statement, time limit, row cap, curated data only, always audited.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATASET_DEFS, QueryError, buildAggregateQuery, buildRowQuery, isAggregate, parseQuerySpec } from '@igw/core';
import { call, signedIn, startAdmin, type AdminHarness, type Signed } from '../helpers/admin';

const sales = DATASET_DEFS['sales_summary']!;

describe('S27 structured query builder', () => {
  it('rejects unknown columns, bad values and bad operators with QueryError', () => {
    const bad: Record<string, string>[] = [
      { 'f.password': 'x' },
      { 'f.order_count': '1 OR 1=1' },
      { 'f.month.gte': '2025-13' },
      { group_by: 'region;drop table products' },
      { sum: 'region' }, // sum of a text column
      { order_by: 'secret' },
      { limit: '100000' },
      { count: '1', order_by: 'month' }, // order by a column that is not in the output
    ];
    for (const q of bad) {
      expect(() => {
        const { spec } = parseQuerySpec(sales, q);
        if (isAggregate(spec)) buildAggregateQuery(sales, spec);
        else buildRowQuery(sales, spec, '0', 11);
      }, JSON.stringify(q)).toThrow(QueryError);
    }
  });

  it('leaves unsupported operators unused, so the caller answers 400 for them', () => {
    expect(parseQuerySpec(sales, { 'f.region.like': 'x', 'f.region;--': 'x' }).used.size).toBe(0);
  });

  it('passes a hostile text value as a bind parameter, never as SQL text', () => {
    const { spec } = parseQuerySpec(sales, { 'f.region': "x' OR 1=1 --" });
    const built = buildRowQuery(sales, spec, '0', 11);
    expect(built.text).not.toContain('OR 1=1');
    expect(built.params).toContain("x' OR 1=1 --");
  });

  it('builds aggregate SQL whose identifiers all come from the allowlist', () => {
    const { spec } = parseQuerySpec(sales, { group_by: 'region', sum: 'total_amount_idr', 'f.month.gte': '2025-01', count: '1', order_by: '-sum_total_amount_idr', limit: '5' });
    const q = buildAggregateQuery(sales, spec);
    expect(q.columns).toEqual(['region', 'sum_total_amount_idr', 'row_count']);
    expect(JSON.stringify(q.params)).toContain('2025-01');
    expect(q.text).not.toContain('2025-01');
  });
});

describe('S27/S28 Explore endpoints', () => {
  let h: AdminHarness;
  let admin: Signed;
  let viewer: Signed;

  beforeAll(async () => {
    h = await startAdmin();
    admin = await signedIn(h, 'admin1');
    viewer = await signedIn(h, 'viewer1');
  });
  afterAll(async () => {
    await h.close();
  });

  const sql = (s: Signed, text: string) => call(h, s, 'POST', '/api/explore/sql', { sql: text });

  it('S27: viewer can preview a dataset and gets the matching /v1 URL', async () => {
    const res = await call(h, viewer, 'POST', '/api/explore/query', {
      dataset: 'sales_summary',
      params: { group_by: 'region', sum: 'total_amount_idr', order_by: '-sum_total_amount_idr' },
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{ mode: string; columns: string[]; rows: Record<string, unknown>[]; api_path: string }>();
    expect(body.mode).toBe('aggregate');
    expect(body.columns).toEqual(['region', 'sum_total_amount_idr']);
    expect(body.rows.length).toBeGreaterThan(0);
    expect(body.api_path).toBe('/v1/datasets/sales_summary?group_by=region&sum=total_amount_idr&order_by=-sum_total_amount_idr');
  });

  it('S27: unknown dataset is 404; unknown parameter or column is 400', async () => {
    expect((await call(h, viewer, 'POST', '/api/explore/query', { dataset: 'api_keys' })).statusCode).toBe(404);
    expect((await call(h, viewer, 'POST', '/api/explore/query', { dataset: 'curated.sales_summary' })).statusCode).toBe(404);
    expect((await call(h, viewer, 'POST', '/api/explore/query', { dataset: 'sales_summary', params: { 'f.key_hash': 'x' } })).statusCode).toBe(400);
    expect((await call(h, viewer, 'POST', '/api/explore/query', { dataset: 'sales_summary', params: { evil: '1' } })).statusCode).toBe(400);
    expect((await call(h, viewer, 'POST', '/api/explore/query', { dataset: 'sales_summary', params: { limit: 5 } })).statusCode).toBe(400);
  });

  it('S28: viewers cannot run raw SQL', async () => {
    const before = await h.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_events WHERE action = 'explore.sql'`);
    expect((await sql(viewer, 'SELECT 1')).statusCode).toBe(403);
    const after = await h.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_events WHERE action = 'explore.sql'`);
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
  });

  it('S28: admin can read curated data, and the statement is audited with the actor', async () => {
    const text = 'SELECT region, sum(total_amount_idr) AS total FROM curated.sales_summary GROUP BY region ORDER BY region';
    const res = await sql(admin, text);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{ columns: string[]; rows: unknown[]; truncated: boolean }>();
    expect(body.columns).toEqual(['region', 'total']);
    expect(body.rows.length).toBeGreaterThan(0);
    const { rows } = await h.owner.query<{ actor_id: string; details: { sql: string; rows: number } }>(
      `SELECT actor_id, details FROM audit_events WHERE action = 'explore.sql' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0]!.actor_id).toBe('admin1');
    expect(rows[0]!.details.sql).toBe(text);
    expect(rows[0]!.details.rows).toBe(body.rows.length);
  });

  it('S28: cannot read admin tables (keys, sessions, connectors, audit, products)', async () => {
    for (const t of ['api_keys', 'admin_sessions', 'oidc_login_states', 'connectors', 'audit_events', 'products', 'product_scopes', 'schema_migrations']) {
      // Unqualified: not even visible. Schema-qualified: refused.
      const bare = await sql(admin, `SELECT * FROM ${t}`);
      expect(bare.statusCode, t).toBe(400);
      expect(bare.json<{ error: { message: string } }>().error.message, t).toMatch(/does not exist|permission denied/);
      const qualified = await sql(admin, `SELECT * FROM public.${t}`);
      expect(qualified.statusCode, t).toBe(400);
      expect(qualified.json<{ error: { message: string } }>().error.message, t).toMatch(/permission denied/);
    }
  });

  it('S28: cannot write, run DDL, chain statements or change role', async () => {
    const cases = [
      "INSERT INTO curated.sales_summary (month, region, order_count, total_amount_idr) VALUES ('2030-01-01', 'X', 1, 1)",
      'DELETE FROM curated.sales_summary',
      'DROP TABLE curated.sales_summary',
      'SET ROLE igw_admin',
      "SELECT 1; DELETE FROM curated.sales_summary",
      "SELECT 1) AS a; DELETE FROM curated.sales_summary; SELECT * FROM (SELECT 1",
      'WITH d AS (DELETE FROM curated.sales_summary RETURNING *) SELECT * FROM d',
      "SELECT set_config('role', 'igw_admin', true)",
      'SELECT * FROM curated.sales_summary FOR UPDATE',
      "SELECT pg_read_file('/etc/passwd')",
      'SELECT lo_import(\'/etc/passwd\')',
    ];
    const before = await h.owner.query<{ n: number }>('SELECT count(*)::int AS n FROM curated.sales_summary');
    for (const text of cases) {
      const res = await sql(admin, text);
      expect(res.statusCode, text).toBe(400);
    }
    const after = await h.owner.query<{ n: number }>('SELECT count(*)::int AS n FROM curated.sales_summary');
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
    // Every attempt is on the record, including ones refused before reaching the database.
    const { rows: refused } = await h.owner.query<{ details: { error: string } }>(
      `SELECT details FROM audit_events WHERE action = 'explore.sql' AND actor_id = 'admin1' AND details->>'sql' = 'DELETE FROM curated.sales_summary' ORDER BY id DESC LIMIT 1`,
    );
    expect(refused[0]?.details.error).toMatch(/refused/);
    // A session-level setting cannot leak into the next query: each raw-SQL connection is thrown away.
    expect((await sql(admin, "SELECT set_config('default_transaction_read_only', 'off', false)")).statusCode).toBe(200);
    expect((await sql(admin, 'DELETE FROM curated.sales_summary')).statusCode).toBe(400);
    // The pool still works and is still read-only after all of that.
    const res = await sql(admin, 'SELECT current_user AS u, current_setting(\'transaction_read_only\') AS ro');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ rows: { u: string; ro: string }[] }>().rows[0]).toEqual({ u: 'igw_explorer_test', ro: 'on' });
  });

  it('S28: long queries are stopped and huge results are capped', async () => {
    const slow = await sql(admin, 'SELECT pg_sleep(7)');
    expect(slow.statusCode).toBe(400);
    expect(slow.json<{ error: { message: string } }>().error.message).toMatch(/timeout|cancel/i);
    const big = await sql(admin, 'SELECT g FROM generate_series(1, 5000) AS g');
    expect(big.statusCode).toBe(200);
    expect(big.json<{ rows: unknown[]; truncated: boolean }>()).toMatchObject({ truncated: true });
    expect(big.json<{ rows: unknown[] }>().rows).toHaveLength(1000);
  }, 20_000);
});
