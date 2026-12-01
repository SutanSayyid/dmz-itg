/**
 * S12 / T9: viewers can read everything but every admin write is refused by
 * the server. S17 / T5: every admin action writes an audit event with the
 * right actor and target. US-04: scopes only from the dataset allowlist.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, createKey, createProduct, signedIn, startAdmin, uniqueName, type AdminHarness, type Signed } from '../helpers/admin';

describe('S12 viewer cannot write; S17 actions are audited; scopes are allowlisted', () => {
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

  it('S12: viewer1 gets 403 on every write, and nothing changes', async () => {
    const p = await createProduct(h, admin);
    const k = await createKey(h, admin, p.id);
    const before = await h.owner.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_events');

    for (const [method, url, body] of [
      ['POST', '/api/products', { name: uniqueName('viewer'), owner_email: 'a@b.test', environment: 'dev' }],
      ['PATCH', `/api/products/${p.id}`, { rate_limit_per_min: 10000 }],
      ['POST', `/api/products/${p.id}/keys`, {}],
      ['POST', `/api/keys/${k.id}/rotate`, {}],
      ['POST', `/api/keys/${k.id}/revoke`, { confirm_prefix: k.prefix, reason: 'x' }],
      ['PUT', `/api/products/${p.id}/scopes`, { scopes: ['read:dataset.sales_summary'] }],
    ] as const) {
      const res = await call(h, viewer, method, url, body);
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.body).not.toContain('igw_dev_'); // no key material in a refusal
    }
    const after = await h.owner.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_events');
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
    const keys = await h.owner.query<{ n: number }>('SELECT count(*)::int AS n FROM api_keys WHERE product_id = $1', [p.id]);
    expect(keys.rows[0]!.n).toBe(1);
  });

  it('S12: viewer1 can read products, keys, scopes, datasets, audit and overview', async () => {
    const p = await createProduct(h, admin);
    for (const url of ['/api/products', `/api/products/${p.id}`, `/api/products/${p.id}/keys`, `/api/products/${p.id}/scopes`, '/api/datasets', '/api/audit', '/api/overview']) {
      expect((await call(h, viewer, 'GET', url)).statusCode, url).toBe(200);
    }
  });

  it('S17: product create/update, key create/rotate/revoke and scope changes are audited with the actor', async () => {
    // Make this product's events straddle a power of ten (e.g. ids 99998 -> 100003), so
    // newest-first ordering is checked numerically, not as text ("99999" > "100000" as text).
    // The next power of ten comes from the digit count (exact), not from log() (floating point,
    // which rounds 1e17+n down to 1e17 and moved the sequence backwards). It never goes past
    // 10^18 - 3, well inside bigint; a test DB that is already that high skips the jump.
    await h.owner.query(
      `SELECT CASE WHEN length((s.v + 3)::text) <= 18
                   THEN setval(pg_get_serial_sequence('audit_events', 'id'), (10::numeric ^ length((s.v + 3)::text))::bigint - 3)
                   ELSE s.v END
         FROM (SELECT last_value AS v FROM audit_events_id_seq) s`,
    );
    const p = await createProduct(h, admin);
    await call(h, admin, 'PATCH', `/api/products/${p.id}`, { rate_limit_per_min: 120, description: 'Nightly sync' });
    const k = await createKey(h, admin, p.id);
    const rotated = (await call(h, admin, 'POST', `/api/keys/${k.id}/rotate`, { grace_hours: 1 })).json<{ id: string; prefix: string }>();
    await call(h, admin, 'POST', `/api/keys/${rotated.id}/revoke`, { confirm_prefix: rotated.prefix, reason: 'test' });
    await call(h, admin, 'PUT', `/api/products/${p.id}/scopes`, { scopes: ['read:dataset.sales_summary'] });

    const events = (await call(h, viewer, 'GET', `/api/audit?product_id=${p.id}`)).json<
      { action: string; actor_id: string; actor_type: string; target_type: string; target_id: string; details: Record<string, unknown> }[]
    >();
    expect(events.map((e) => e.action).reverse()).toEqual([
      'product.create', 'product.update', 'key.create', 'key.rotate', 'key.revoke', 'scope.update',
    ]);
    for (const e of events) expect(e).toMatchObject({ actor_type: 'admin', actor_id: 'admin1' });
    const byAction = Object.fromEntries(events.map((e) => [e.action, e]));
    expect(byAction['product.update']!.details).toMatchObject({ changed: { rate_limit_per_min: { before: 60, after: 120 } } });
    expect(byAction['key.rotate']).toMatchObject({ target_type: 'api_key', target_id: k.id });
    expect(byAction['key.revoke']!.details).toMatchObject({ prefix: rotated.prefix, reason: 'test' });
    expect(byAction['scope.update']!.details).toMatchObject({ added: ['read:dataset.sales_summary'], removed: [] });
  });

  it('US-04: a new product has no scopes; only allowlisted datasets can be granted', async () => {
    const p = await createProduct(h, admin);
    expect((await call(h, admin, 'GET', `/api/products/${p.id}/scopes`)).json()).toEqual([]);

    for (const scopes of [['read:dataset.payroll'], ['read:dataset.sales_summary', 'read:dataset.sales_summary'], ['write:dataset.sales_summary'], ["read:dataset.sales_summary' OR 1=1"]]) {
      expect((await call(h, admin, 'PUT', `/api/products/${p.id}/scopes`, { scopes })).statusCode, scopes.join()).toBe(400);
    }
    const ok = await call(h, admin, 'PUT', `/api/products/${p.id}/scopes`, { scopes: ['read:dataset.regional_targets'] });
    expect(ok.json<{ scope: string }[]>().map((s) => s.scope)).toEqual(['read:dataset.regional_targets']);

    // Defence in depth: the database refuses a non-allowlisted scope even from the owner.
    await expect(
      h.owner.query(`INSERT INTO product_scopes (product_id, scope, granted_by) VALUES ($1, 'read:dataset.payroll', 'x')`, [p.id]),
    ).rejects.toThrow(/not on the dataset allowlist/);
  });

  it('input is validated: bad ids are 404, bad fields are 400 with field names, duplicate names 409', async () => {
    expect((await call(h, admin, 'GET', "/api/products/1' OR '1'='1")).statusCode).toBe(404);
    expect((await call(h, admin, 'GET', '/api/products/00000000-0000-0000-0000-000000000000')).statusCode).toBe(404);
    const bad = await call(h, admin, 'POST', '/api/products', { name: '', owner_email: 'nope', environment: 'staging' });
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json<{ error: { fields: Record<string, string> } }>().error.fields).sort()).toEqual(['environment', 'name', 'owner_email']);
    const p = await createProduct(h, admin);
    const dup = await call(h, admin, 'POST', '/api/products', { name: p.name, owner_email: 'a@b.test', environment: 'dev' });
    expect(dup.statusCode).toBe(409);
  });
});
