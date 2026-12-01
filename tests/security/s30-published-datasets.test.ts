/**
 * S30, Phase 6b (ADR-0012): publishing pulled landing tables as datasets.
 * T6/T9: only admins publish and unpublish; only ticked columns ever leave;
 *   a product still needs the scope; unpublishing removes rows and grants.
 * T3: published column names never come from a request (checked against the
 *   puller's catalog), values stay bind parameters.
 * T10: the data and explorer roles can only read published rows; curated
 *   datasets cannot be removed even with the admin role.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRun } from '../../apps/puller/src/run';
import { call, createProduct, signedIn, startAdmin, type AdminHarness, type Signed } from '../helpers/admin';
import { get, seedProduct, startData, type DataHarness } from '../helpers/data';
import { expectRejected } from '../helpers/db';
import { startPuller, type PullerFixture } from '../helpers/puller';

describe('S30 published datasets', () => {
  let h: AdminHarness;
  let d: DataHarness;
  let admin: Signed;
  let viewer: Signed;
  let f: PullerFixture;
  let landingTable: string;
  let connectorId: string;
  const dataset = `pub_${Date.now().toString(36)}`;

  /** Run the queued (or a new) pull for the connector, as the puller would. */
  async function pull() {
    const queued = await h.owner.query<{ id: string }>(`SELECT id FROM connector_runs WHERE connector_id = $1 AND status = 'queued'`, [connectorId]);
    let runId = queued.rows[0]?.id;
    if (!runId) {
      const res = await call(h, admin, 'POST', `/api/connectors/${connectorId}/run`);
      expect(res.statusCode).toBe(202);
      runId = res.json<{ id: string }>().id;
    }
    await h.owner.query(`UPDATE connector_runs SET status = 'running' WHERE id = $1`, [runId]);
    expect(await executeRun(f.deps, runId, connectorId)).toBe('succeeded');
  }

  beforeAll(async () => {
    h = await startAdmin();
    d = await startData();
    admin = await signedIn(h, 'admin1');
    viewer = await signedIn(h, 'viewer1');
    f = await startPuller(h.owner, h.config.encryptionKey);
    const p = await createProduct(h, admin);
    const res = await call(h, admin, 'PUT', `/api/products/${p.id}/connector`, {
      host: f.conn.host, port: f.conn.port, database: f.conn.database, ssl: f.conn.ssl,
      username: f.reader.username, password: f.reader.password, tables: ['orders'],
    });
    expect(res.statusCode).toBe(200);
    connectorId = res.json<{ id: string }>().id;
    await pull();
    const { rows } = await h.owner.query<{ landing_table: string }>('SELECT landing_table FROM landing_tables WHERE connector_id = $1', [connectorId]);
    landingTable = rows[0]!.landing_table;
  }, 60_000);
  afterAll(async () => {
    await f.close();
    await d.close();
    await h.close();
  });

  it('the puller records what it loaded; viewers can see the catalog with publishable kinds', async () => {
    const res = await call(h, viewer, 'GET', '/api/landing-tables');
    expect(res.statusCode).toBe(200);
    const t = res.json<{ landing_table: string; row_count: number; columns: { name: string; kind: string | null }[] }[]>().find((x) => x.landing_table === landingTable)!;
    expect(t.row_count).toBe(25);
    expect(Object.fromEntries(t.columns.map((c) => [c.name, c.kind]))).toEqual({ order_id: 'text', created_at: 'timestamp', region: 'text', amount: 'numeric' });
    expect(res.body).not.toContain(f.reader.password);
  });

  it('viewers cannot publish; bad names, unknown or internal columns and taken names are refused', async () => {
    const good = { name: dataset, description: 'Orders by region', landing_table: landingTable, columns: ['region', 'amount'] };
    expect((await call(h, viewer, 'POST', '/api/datasets', good)).statusCode).toBe(403);
    for (const [body, field] of [
      [{ ...good, name: 'Bad-Name' }, 'name'],
      [{ ...good, name: 'x; drop table datasets' }, 'name'],
      [{ ...good, columns: [] }, 'columns'],
      [{ ...good, columns: ['region', 'password'] }, 'columns'],
      [{ ...good, columns: ['_loaded_at'] }, 'columns.0'],
      [{ ...good, columns: ["region'::text) OR 1=1 --"] }, 'columns.0'],
      [{ ...good, landing_table: 'gateway.api_keys' }, 'landing_table'],
      [{ ...good, landing_table: 'nope__orders' }, 'landing_table'],
      [{ ...good, name: 'sales_summary' }, 'name'],
    ] as const) {
      const res = await call(h, admin, 'POST', '/api/datasets', body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(Object.keys(res.json<{ error: { fields: Record<string, string> } }>().error.fields), JSON.stringify(body)).toContain(field);
    }
    const n = await h.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM datasets WHERE kind = 'published' AND name = $1`, [dataset]);
    expect(n.rows[0]!.n).toBe(0);
  });

  it('an admin publishes chosen columns; the next pull fills only those columns; it is audited', async () => {
    const res = await call(h, admin, 'POST', '/api/datasets', {
      name: dataset, description: 'Orders by region (synthetic)', landing_table: landingTable, columns: ['region', 'amount', 'created_at'],
    });
    expect(res.statusCode, res.body).toBe(201);
    await pull();
    const rows = await h.owner.query<{ data: Record<string, string> }>('SELECT data FROM published.rows WHERE dataset = $1', [dataset]);
    expect(rows.rows).toHaveLength(25);
    for (const r of rows.rows) expect(Object.keys(r.data).sort()).toEqual(['amount', 'created_at', 'region']);
    const audit = await h.owner.query<{ actor_id: string; details: { columns: string[] } }>(
      `SELECT actor_id, details FROM audit_events WHERE action = 'dataset.publish' AND target_id = $1`, [dataset]);
    expect(audit.rows[0]).toMatchObject({ actor_id: 'admin1', details: { columns: ['region', 'amount', 'created_at'] } });
  });

  it('the data API serves it only to a product with the scope, with only the published columns', async () => {
    const none = await seedProduct(d);
    expect((await get(d, `/v1/datasets/${dataset}`, none.key)).statusCode).toBe(403);
    const p = await seedProduct(d, { scopes: [`read:dataset.${dataset}`], rateLimit: 1000 });
    const list = await get(d, '/v1/datasets', p.key);
    expect(list.json<{ datasets: { name: string; columns: { name: string; type: string }[] }[] }>().datasets).toEqual([
      { name: dataset, description: 'Orders by region (synthetic)', columns: [{ name: 'region', type: 'text' }, { name: 'amount', type: 'numeric' }, { name: 'created_at', type: 'timestamp' }] },
    ]);
    const rows = await get(d, `/v1/datasets/${dataset}?page_size=500`, p.key);
    expect(rows.statusCode, rows.body).toBe(200);
    const body = rows.json<{ columns: string[]; rows: Record<string, string>[] }>();
    expect(body.columns).toEqual(['region', 'amount', 'created_at']);
    expect(body.rows).toHaveLength(25);
    expect(rows.body).not.toContain('order_id');
    expect(body.rows[0]!['created_at']).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

    // Grouped totals equal the product database's own answer.
    const agg = await get(d, `/v1/datasets/${dataset}?group_by=region&sum=amount&count=1&order_by=region`, p.key);
    expect(agg.statusCode, agg.body).toBe(200);
    const truth = await f.product.query<{ region: string; sum_amount: string; row_count: number }>(
      'SELECT region, sum(amount)::text AS sum_amount, count(*)::int AS row_count FROM orders GROUP BY region ORDER BY region');
    expect(agg.json<{ rows: unknown[] }>().rows).toEqual(truth.rows);

    // Typed filters work and stay bind parameters; hostile values are 400.
    const recent = await get(d, `/v1/datasets/${dataset}?f.created_at.gte=2000-01-01T00:00:00Z&f.region=Medan&count=1`, p.key);
    expect(recent.json<{ rows: { row_count: number }[] }>().rows[0]!.row_count).toBe(truth.rows.find((r) => r.region === 'Medan')!.row_count);
    for (const q of ["f.created_at.gte=2025-01-01'; drop table x --", 'f.amount=1 OR 1=1', 'f.order_id=x', 'sum=region']) {
      expect((await get(d, `/v1/datasets/${dataset}?${q}`, p.key)).statusCode, q).toBe(400);
    }
  });

  it('Explore previews it, and its URL matches the data API', async () => {
    const res = await call(h, viewer, 'POST', '/api/explore/query', { dataset, params: { group_by: 'region', sum: 'amount' } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ api_path: string; rows: unknown[] }>()).toMatchObject({ api_path: `/v1/datasets/${dataset}?group_by=region&sum=amount` });
  });

  it('database roles: data and explorer only read published rows; admin cannot remove a curated dataset', async () => {
    await h.owner.query('BEGIN');
    try {
      for (const role of ['igw_data', 'igw_explorer']) {
        await h.owner.query(`SET LOCAL ROLE ${role}`);
        expect((await h.owner.query('SELECT count(*) FROM published.rows WHERE dataset = $1', [dataset])).rows).toHaveLength(1);
        await expectRejected(h.owner, `INSERT INTO published.rows (dataset, row_id, data) VALUES ($1, 999999, '{}')`, [dataset], /permission denied/);
        await expectRejected(h.owner, 'DELETE FROM published.rows WHERE dataset = $1', [dataset], /permission denied/);
        // igw_data: permission denied; igw_explorer cannot even see the public schema.
        await expectRejected(h.owner, 'DELETE FROM datasets WHERE name = $1', [dataset], /permission denied|does not exist/);
        await h.owner.query('RESET ROLE');
      }
      await h.owner.query('SET LOCAL ROLE igw_admin');
      await expectRejected(h.owner, `DELETE FROM datasets WHERE name = 'sales_summary'`, [], /curated/);
      await expectRejected(h.owner, `INSERT INTO published.rows (dataset, row_id, data) VALUES ($1, 999999, '{}')`, [dataset], /permission denied/);
    } finally {
      await h.owner.query('ROLLBACK');
    }
  });

  it('unpublish needs the typed name, refuses curated datasets, and removes rows and every grant', async () => {
    const p = await seedProduct(d, { scopes: [`read:dataset.${dataset}`] });
    expect((await call(h, viewer, 'POST', `/api/datasets/${dataset}/unpublish`, { confirm_name: dataset })).statusCode).toBe(403);
    expect((await call(h, admin, 'POST', `/api/datasets/${dataset}/unpublish`, { confirm_name: 'wrong' })).statusCode).toBe(400);
    expect((await call(h, admin, 'POST', '/api/datasets/sales_summary/unpublish', { confirm_name: 'sales_summary' })).statusCode).toBe(409);

    const res = await call(h, admin, 'POST', `/api/datasets/${dataset}/unpublish`, { confirm_name: dataset });
    expect(res.statusCode, res.body).toBe(200);
    const left = await h.owner.query<{ ds: number; rows: number; scopes: number }>(
      `SELECT (SELECT count(*)::int FROM datasets WHERE name = $1) AS ds,
              (SELECT count(*)::int FROM published.rows WHERE dataset = $1) AS rows,
              (SELECT count(*)::int FROM product_scopes WHERE scope = $2) AS scopes`,
      [dataset, `read:dataset.${dataset}`]);
    expect(left.rows[0]).toEqual({ ds: 0, rows: 0, scopes: 0 });
    expect((await get(d, `/v1/datasets/${dataset}`, p.key)).statusCode).toBe(404);
    const audit = await h.owner.query(`SELECT 1 FROM audit_events WHERE action = 'dataset.unpublish' AND target_id = $1 AND actor_id = 'admin1'`, [dataset]);
    expect(audit.rowCount).toBe(1);
    // Curated data is untouched.
    expect((await h.owner.query(`SELECT 1 FROM datasets WHERE name = 'sales_summary'`)).rowCount).toBe(1);
  });
});
