/**
 * Data API (DMZ-facing), threats T1, T3, T6, T7, T8, T10:
 * S3/S4 over HTTP, S7-S9 scopes and columns, S15-S16 injection and input,
 * S19-S20 secrets and errors, S22 rate limit, S26 plane separation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBase62 } from '@igw/core';
import { get, seedKey, seedProduct, startData, type DataHarness } from '../helpers/data';
import { startAdmin } from '../helpers/admin';

describe('data API', () => {
  let h: DataHarness;
  beforeAll(async () => {
    h = await startData((app) => {
      app.get('/v1/__test__/boom', () => Promise.reject(new Error('pg password=hunter2 at /srv/data/app.ts:9')));
    });
  });
  afterAll(async () => {
    await h.close();
  });

  it('health is public and says nothing else', async () => {
    const res = await get(h, '/v1/health');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  describe('S3/S4 every key problem is the same 401; revocation is immediate', () => {
    it('missing, malformed, random, one-char-changed, expired, revoked and disabled-product keys', async () => {
      const good = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      const changed = good.key.slice(0, -1) + (good.key.endsWith('A') ? 'B' : 'A');
      const expired = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      await h.owner.query(`UPDATE api_keys SET created_at = now() - interval '40 days', expires_at = now() - interval '1 second' WHERE id = $1`, [expired.keyRowId]);
      const revoked = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      await h.owner.query(`UPDATE api_keys SET status = 'revoked', revoked_at = now(), revoked_by = 'test' WHERE id = $1`, [revoked.keyRowId]);
      const disabled = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      await h.owner.query('UPDATE products SET disabled_at = now() WHERE id = $1', [disabled.productId]);

      const attempts: [string, Record<string, string>][] = [
        ['no header', {}],
        ['basic auth', { authorization: 'Basic dXNlcjpwYXNz' }],
        ['bearer junk', { authorization: 'Bearer not-a-key' }],
        ['random well-formed', { authorization: `Bearer igw_dev_${randomBase62(12)}_${randomBase62(43)}` }],
        ['one char changed', { authorization: `Bearer ${changed}` }],
        ['expired', { authorization: `Bearer ${expired.key}` }],
        ['revoked', { authorization: `Bearer ${revoked.key}` }],
        ['product disabled', { authorization: `Bearer ${disabled.key}` }],
        ['key in X-API-Key (not accepted)', { 'x-api-key': good.key }],
      ];
      for (const [label, headers] of attempts) {
        const res = await get(h, '/v1/datasets/sales_summary', null, headers);
        expect(res.statusCode, label).toBe(401);
        const { error } = res.json<{ error: { code: string; message: string } }>();
        expect({ code: error.code, message: error.message }, label).toEqual({ code: 'unauthorized', message: 'Missing or invalid API key.' });
        expect(res.headers['www-authenticate']).toBe('Bearer');
      }
      expect((await get(h, '/v1/datasets/sales_summary', good.key)).statusCode).toBe(200); // control
    });

    it('S4: a key revoked by an admin fails on the very next request', async () => {
      const p = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      expect((await get(h, '/v1/datasets/sales_summary?page_size=1', p.key)).statusCode).toBe(200);
      await h.owner.query(`UPDATE api_keys SET status = 'revoked', revoked_at = now(), revoked_by = 'admin1' WHERE id = $1`, [p.keyRowId]);
      expect((await get(h, '/v1/datasets/sales_summary?page_size=1', p.key)).statusCode).toBe(401);
    });
  });

  describe('S7-S9 scopes and columns', () => {
    it('S7: a new product (no scopes) gets 403 on every dataset and lists none', async () => {
      const p = await seedProduct(h);
      for (const ds of ['sales_summary', 'regional_targets']) {
        expect((await get(h, `/v1/datasets/${ds}`, p.key)).statusCode, ds).toBe(403);
      }
      expect((await get(h, '/v1/datasets', p.key)).json()).toEqual({ datasets: [] });
    });

    it('S8: product A cannot read a dataset only product B is scoped for', async () => {
      const a = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      const b = await seedProduct(h, { scopes: ['read:dataset.regional_targets'] });
      expect((await get(h, '/v1/datasets/regional_targets', a.key)).statusCode).toBe(403);
      expect((await get(h, '/v1/datasets/sales_summary', b.key)).statusCode).toBe(403);
      expect((await get(h, '/v1/datasets/regional_targets', b.key)).statusCode).toBe(200);
      expect((await get(h, '/v1/datasets', a.key)).json<{ datasets: { name: string }[] }>().datasets.map((d) => d.name)).toEqual(['sales_summary']);
    });

    it('S9: page_size above 500 (or invalid) is refused; only allowlisted columns are returned', async () => {
      const p = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      for (const q of ['page_size=100000', 'page_size=501', 'page_size=0', 'page_size=-1', 'page_size=abc', 'page_size=1.5', 'limit=10']) {
        expect((await get(h, `/v1/datasets/sales_summary?${q}`, p.key)).statusCode, q).toBe(400);
      }
      const res = await get(h, '/v1/datasets/sales_summary?page_size=500', p.key);
      const body = res.json<{ columns: string[]; rows: Record<string, unknown>[] }>();
      expect(body.columns).toEqual(['month', 'region', 'order_count', 'total_amount_idr']);
      for (const row of body.rows) expect(Object.keys(row)).toEqual(body.columns);
      expect(res.body).not.toContain('row_id');
    });

    it('keyset pagination walks every row exactly once', async () => {
      const p = await seedProduct(h, { scopes: ['read:dataset.sales_summary'], rateLimit: 1000 });
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 10; i++) {
        const url: string = `/v1/datasets/sales_summary?page_size=50${cursor ? `&cursor=${cursor}` : ''}`;
        const body = (await get(h, url, p.key)).json<{ rows: { month: string; region: string }[]; next_cursor: string | null }>();
        seen.push(...body.rows.map((r) => `${r.month}/${r.region}`));
        cursor = body.next_cursor;
        if (!cursor) break;
      }
      expect(seen).toHaveLength(120);
      expect(new Set(seen).size).toBe(120);
      expect(seen[0]).toBe('2025-01/Jakarta');
    });

    it('structured queries: every filter shape, in row and grouped mode, matches the owner-computed answer', async () => {
      const p = await seedProduct(h, { scopes: ['read:dataset.sales_summary'], rateLimit: 1000 });
      const truth = async (where: string, params: unknown[]) =>
        (await h.owner.query<{ n: number; total: string }>(
          `SELECT count(*)::int AS n, coalesce(sum(total_amount_idr), 0)::text AS total FROM curated.sales_summary WHERE ${where}`,
          params,
        )).rows[0]!;
      const cases: [string, string, unknown[]][] = [
        ['f.region=Jakarta', 'region = $1', ['Jakarta']],
        ['f.region=Jakarta,Medan', 'region = ANY($1)', [['Jakarta', 'Medan']]],
        ['f.month=2025-03', "month = '2025-03-01'", []],
        ['f.month.gte=2025-07&f.month.lte=2025-09', "month BETWEEN '2025-07-01' AND '2025-09-01'", []],
        ['f.order_count.gte=40&f.region=Bandung', 'order_count >= 40 AND region = $1', ['Bandung']],
        ['f.total_amount_idr.lte=50000000', 'total_amount_idr <= 50000000', []],
      ];
      for (const [q, where, params] of cases) {
        const want = await truth(where, params);
        const rows = await get(h, `/v1/datasets/sales_summary?${q}&page_size=500`, p.key);
        expect(rows.statusCode, `${q}: ${rows.body}`).toBe(200);
        expect(rows.json<{ rows: unknown[] }>().rows, q).toHaveLength(want.n);
        const agg = await get(h, `/v1/datasets/sales_summary?${q}&sum=total_amount_idr&count=1`, p.key);
        expect(agg.statusCode, `${q}: ${agg.body}`).toBe(200);
        const row = agg.json<{ rows: { sum_total_amount_idr: string | null; row_count: number }[] }>().rows[0]!;
        expect(row.row_count, q).toBe(want.n);
        expect(row.sum_total_amount_idr ?? '0', q).toBe(want.total);
      }
    });
  });

  describe('S15-S16 injection and malformed input', () => {
    it('S15: injection-shaped or unknown dataset names are 404, never data', async () => {
      const p = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      for (const path of [
        '/v1/datasets/sales_summary%27%20OR%201=1',
        '/v1/datasets/sales_summary;DROP%20TABLE%20products',
        '/v1/datasets/..%2Fadmin',
        '/v1/datasets/SALES_SUMMARY',
        '/v1/datasets/payroll',
        '/v1/datasets/curated.sales_summary',
      ]) {
        const res = await get(h, path, p.key);
        expect(res.statusCode, path).toBe(404);
        expect(res.body).not.toContain('Jakarta');
      }
    });

    it('S16: a malformed cursor is a 400, not a server error', async () => {
      const p = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      const bad = ["' OR 1=1 --", 'abc', Buffer.from('r:0').toString('base64url'), Buffer.from('r:-5').toString('base64url'),
        Buffer.from("r:1 OR 1=1").toString('base64url'), Buffer.from('r:99999999999999999999').toString('base64url'), 'x'.repeat(41)];
      for (const c of bad) {
        expect((await get(h, `/v1/datasets/sales_summary?cursor=${encodeURIComponent(c)}`, p.key)).statusCode, c).toBe(400);
      }
    });
  });

  describe('S19-S20 secrets and errors', () => {
    it('S19: the key (or its secret part) never appears in logs, including on failures', async () => {
      const p = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      await get(h, '/v1/datasets/sales_summary', p.key);
      await get(h, '/v1/datasets/regional_targets', p.key); // 403
      await get(h, '/v1/datasets/sales_summary', `${p.key}x`); // 401
      const secret = p.key.split('_')[3]!;
      expect(h.logs()).toContain('/v1/datasets/sales_summary');
      expect(h.logs()).not.toContain(secret);
      const { rows } = await h.owner.query<{ all: string }>(`SELECT string_agg(a::text, ' ') AS all FROM audit_events a`);
      expect(rows[0]!.all).not.toContain(secret);
    });

    it('S20: a server error returns a generic message with a request_id and no stack trace', async () => {
      const res = await get(h, '/v1/__test__/boom');
      expect(res.statusCode).toBe(500);
      const body = res.json<{ error: { code: string; message: string; request_id: string } }>();
      expect(body.error).toMatchObject({ code: 'internal', message: 'Something went wrong.' });
      expect(body.error.request_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(res.body).not.toMatch(/hunter2|app\.ts|at \//);
    });

    it('security headers and no caching', async () => {
      const res = await get(h, '/v1/health');
      expect(res.headers['content-security-policy']).toContain("default-src 'none'");
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });
  });

  describe('S22 rate limit', () => {
    const waitForFreshMinute = async () => {
      const s = new Date().getUTCSeconds();
      if (s > 45) await new Promise((r) => setTimeout(r, (61 - s) * 1000));
    };

    it('61 requests in one minute: the 61st is 429 with Retry-After', async () => {
      await waitForFreshMinute();
      const p = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      for (let i = 1; i <= 60; i++) {
        expect((await get(h, '/v1/datasets/sales_summary?page_size=1', p.key)).statusCode, `request ${i}`).toBe(200);
      }
      const limited = await get(h, '/v1/datasets/sales_summary?page_size=1', p.key);
      expect(limited.statusCode).toBe(429);
      const retry = Number(limited.headers['retry-after']);
      expect(retry).toBeGreaterThanOrEqual(1);
      expect(retry).toBeLessThanOrEqual(60);
    }, 60_000);

    it('the limit is per key and follows the product setting', async () => {
      await waitForFreshMinute();
      const p = await seedProduct(h, { scopes: ['read:dataset.sales_summary'], rateLimit: 3 });
      const other = await seedKey(h, p.productId);
      for (let i = 0; i < 3; i++) expect((await get(h, '/v1/datasets', p.key)).statusCode).toBe(200);
      expect((await get(h, '/v1/datasets', p.key)).statusCode).toBe(429);
      expect((await get(h, '/v1/datasets', other.key)).statusCode).toBe(200); // a different key has its own budget
    }, 60_000);
  });

  it('every call is audited with prefix, product, status and rows; last_used_at is set', async () => {
    const p = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
    await get(h, '/v1/datasets/sales_summary?page_size=7', p.key);
    await get(h, '/v1/datasets/regional_targets', p.key);
    // The audit row is written after the response is sent (no latency for the caller), so wait for it.
    type Row = { actor_id: string; target_id: string; details: { product_id: string; status: number; rows: number } };
    let rows: Row[] = [];
    for (let i = 0; i < 20 && rows.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 50));
      rows = (await h.owner.query<Row>(
        `SELECT actor_id, target_id, details FROM audit_events WHERE action = 'api.request' AND actor_id = $1 ORDER BY id`,
        [p.prefix],
      )).rows;
    }
    expect(rows.map((r) => [r.target_id, r.details.status, r.details.rows])).toEqual([
      ['sales_summary', 200, 7],
      ['regional_targets', 403, 0],
    ]);
    expect(rows[0]!.details.product_id).toBe(p.productId);
    const used = await h.owner.query<{ used: boolean }>('SELECT last_used_at IS NOT NULL AS used FROM api_keys WHERE id = $1', [p.keyRowId]);
    expect(used.rows[0]!.used).toBe(true);
  });

  it('S26: the data API has no admin routes, and the admin API does not serve data routes', async () => {
    for (const path of ['/api/me', '/api/products', '/api/auth/login', '/auth/login', '/products', '/api/keys/x/revoke']) {
      expect((await get(h, path)).statusCode, path).toBe(404);
    }
    const admin = await startAdmin();
    try {
      const p = await seedProduct(h, { scopes: ['read:dataset.sales_summary'] });
      const res = await admin.app.inject({ method: 'GET', url: '/v1/datasets/sales_summary', headers: { authorization: `Bearer ${p.key}` } });
      expect(res.statusCode).not.toBe(200);
      expect(res.body).not.toContain('Jakarta');
    } finally {
      await admin.close();
    }
  });

  it('the data API logs in as a role that is a member of igw_data only', async () => {
    const { rows } = await h.owner.query<{ role: string }>(
      `SELECT g.rolname AS role FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member JOIN pg_roles g ON g.oid = m.roleid
        WHERE r.rolname = 'igw_data_test'`,
    );
    expect(rows.map((r) => r.role)).toEqual(['igw_data']);
  });
});
