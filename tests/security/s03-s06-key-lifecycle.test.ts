/**
 * S3-S6 / T1: key verification (the function the data API will call in
 * Phase 3) refuses every bad key the same way, revocation is immediate,
 * rotation keeps both keys working only for the grace period, and a product
 * never has more than two live keys.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { pgConfig, randomBase62, verifyApiKey } from '@igw/core';
import { testDbUrl } from '../helpers/db';
import { call, createKey, createProduct, signedIn, startAdmin, type AdminHarness, type Signed } from '../helpers/admin';

describe('S3-S6 key lifecycle', () => {
  let h: AdminHarness;
  let admin: Signed;
  // Verification runs as the owner here; Phase 3 runs it as igw_data (S23 already proves that role can read these tables).
  let db: pg.Pool;
  const verify = (key: unknown) => verifyApiKey(db, h.config.pepper, key);

  beforeAll(async () => {
    h = await startAdmin();
    admin = await signedIn(h, 'admin1');
    db = new pg.Pool({ ...pgConfig(testDbUrl()), max: 2 });
  });
  afterAll(async () => {
    await db.end();
    await h.close();
  });

  it('a valid key verifies, with its product and scopes', async () => {
    const p = await createProduct(h, admin);
    await call(h, admin, 'PUT', `/api/products/${p.id}/scopes`, { scopes: ['read:dataset.sales_summary'] });
    const k = await createKey(h, admin, p.id);
    expect(await verify(k.key)).toMatchObject({ productId: p.id, prefix: k.prefix, scopes: ['read:dataset.sales_summary'] });
  });

  it('S3: missing, random, one-character-changed, expired, revoked and disabled-product keys all fail the same way', async () => {
    const p = await createProduct(h, admin);
    const good = await createKey(h, admin, p.id);
    const last = good.key.at(-1)!;
    const changed = good.key.slice(0, -1) + (last === 'A' ? 'B' : 'A');

    const expired = await createKey(h, admin, (await createProduct(h, admin)).id);
    await h.owner.query(`UPDATE api_keys SET created_at = now() - interval '31 days', expires_at = now() - interval '1 second' WHERE id = $1`, [expired.id]);

    const revokedP = await createProduct(h, admin);
    const revoked = await createKey(h, admin, revokedP.id);
    await call(h, admin, 'POST', `/api/keys/${revoked.id}/revoke`, { confirm_prefix: revoked.prefix, reason: 'test' });

    const disabledP = await createProduct(h, admin);
    const onDisabled = await createKey(h, admin, disabledP.id);
    await call(h, admin, 'PATCH', `/api/products/${disabledP.id}`, { disabled: true });

    const wellFormedUnknown = `igw_dev_${randomBase62(12)}_${randomBase62(43)}`;
    const wrongEnv = good.key.replace('igw_dev_', 'igw_prod_');
    for (const bad of [undefined, '', 'Bearer x', 'random', wellFormedUnknown, changed, wrongEnv, expired.key, revoked.key, onDisabled.key, good.key + 'x']) {
      expect(await verify(bad), String(bad)).toBeNull();
    }
    expect(await verify(good.key)).not.toBeNull(); // control
  });

  it('S4: a revoked key fails on the very next check; revoke needs the typed prefix and a reason', async () => {
    const p = await createProduct(h, admin);
    const k = await createKey(h, admin, p.id);
    expect(await verify(k.key)).not.toBeNull();

    const wrong = await call(h, admin, 'POST', `/api/keys/${k.id}/revoke`, { confirm_prefix: 'igw_dev_wrongwrongwr', reason: 'leak' });
    expect(wrong.statusCode).toBe(400);
    expect((await call(h, admin, 'POST', `/api/keys/${k.id}/revoke`, { confirm_prefix: k.prefix, reason: '' })).statusCode).toBe(400);
    expect(await verify(k.key)).not.toBeNull(); // still valid after refused attempts

    const ok = await call(h, admin, 'POST', `/api/keys/${k.id}/revoke`, { confirm_prefix: k.prefix, reason: 'pasted in chat' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'revoked', revoked_by: 'admin1', revoke_reason: 'pasted in chat' });
    expect(await verify(k.key)).toBeNull();
    expect((await call(h, admin, 'POST', `/api/keys/${k.id}/revoke`, { confirm_prefix: k.prefix, reason: 'again' })).statusCode).toBe(409);
  });

  it('S5: during rotation both keys work; after the grace period only the new one does', async () => {
    const p = await createProduct(h, admin);
    const old = await createKey(h, admin, p.id);
    const res = await call(h, admin, 'POST', `/api/keys/${old.id}/rotate`, { grace_hours: 24 });
    expect(res.statusCode).toBe(201);
    const fresh = res.json<{ id: string; key: string }>();
    expect(fresh.key).not.toBe(old.key);

    expect(await verify(old.key)).not.toBeNull();
    expect(await verify(fresh.key)).not.toBeNull();

    const keys = (await call(h, admin, 'GET', `/api/products/${p.id}/keys`)).json<{ id: string; status: string; expires_at: string }[]>();
    const oldRow = keys.find((k) => k.id === old.id)!;
    expect(oldRow.status).toBe('rotating');
    const graceEnd = new Date(oldRow.expires_at).getTime() - Date.now();
    expect(graceEnd).toBeGreaterThan(23 * 3600_000);
    expect(graceEnd).toBeLessThanOrEqual(24 * 3600_000);

    // Grace period over (shift both timestamps back, as real elapsed time would):
    await h.owner.query(
      `UPDATE api_keys SET created_at = created_at - interval '25 hours', expires_at = now() - interval '1 second' WHERE id = $1`,
      [old.id],
    );
    expect(await verify(old.key)).toBeNull();
    expect(await verify(fresh.key)).not.toBeNull();
  });

  it('S5: the grace period never extends an old key past its own expiry', async () => {
    const p = await createProduct(h, admin);
    const old = await createKey(h, admin, p.id);
    await h.owner.query(`UPDATE api_keys SET expires_at = now() + interval '2 hours' WHERE id = $1`, [old.id]);
    await call(h, admin, 'POST', `/api/keys/${old.id}/rotate`, { grace_hours: 168 });
    const { rows } = await h.owner.query<{ hours: number }>(
      `SELECT extract(epoch FROM expires_at - now()) / 3600 AS hours FROM api_keys WHERE id = $1`,
      [old.id],
    );
    expect(Number(rows[0]!.hours)).toBeLessThanOrEqual(2);
  });

  it('S6: a product cannot have more than 2 live keys (create or rotate)', async () => {
    const p = await createProduct(h, admin);
    const a = await createKey(h, admin, p.id);
    await createKey(h, admin, p.id);
    const third = await call(h, admin, 'POST', `/api/products/${p.id}/keys`, {});
    expect(third.statusCode).toBe(409);
    expect(third.json()).toMatchObject({ error: { code: 'key_limit' } });
    expect((await call(h, admin, 'POST', `/api/keys/${a.id}/rotate`, {})).statusCode).toBe(409);

    await call(h, admin, 'POST', `/api/keys/${a.id}/revoke`, { confirm_prefix: a.prefix, reason: 'make room' });
    expect((await call(h, admin, 'POST', `/api/products/${p.id}/keys`, {})).statusCode).toBe(201);
  });

  it('S6: two simultaneous creates cannot both pass the cap', async () => {
    const p = await createProduct(h, admin);
    await createKey(h, admin, p.id);
    const results = await Promise.all([1, 2, 3].map(() => call(h, admin, 'POST', `/api/products/${p.id}/keys`, {})));
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    const { rows } = await h.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM api_keys WHERE product_id = $1 AND status IN ('active','rotating') AND expires_at > now()`,
      [p.id],
    );
    expect(rows[0]!.n).toBe(2);
  });

  it('expiry choice is limited to 30, 60 or 90 days', async () => {
    const p = await createProduct(h, admin);
    for (const days of [0, 1, 91, 365, '90']) {
      expect((await call(h, admin, 'POST', `/api/products/${p.id}/keys`, { expires_in_days: days })).statusCode, String(days)).toBe(400);
    }
    const k = await createKey(h, admin, p.id, { expires_in_days: 60 });
    const days = (new Date(k.expires_at).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(59.9);
    expect(days).toBeLessThanOrEqual(60);
  });
});
