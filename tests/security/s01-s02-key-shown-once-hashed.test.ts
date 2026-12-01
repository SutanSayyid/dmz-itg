/**
 * S1 / S2 / T1, T7: the full key is returned exactly once (by create), never
 * by any later read, and is stored only as HMAC-SHA256(pepper, key): not in
 * any column, not in the audit log, not in logs.
 */
import { createHash, createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEY_PATTERN } from '@igw/core';
import { call, createKey, createProduct, signedIn, startAdmin, type AdminHarness, type Signed } from '../helpers/admin';

describe('S1/S2 API keys are shown once and stored hashed', () => {
  let h: AdminHarness;
  let admin: Signed;
  let productId: string;
  let created: Awaited<ReturnType<typeof createKey>>;
  let secret: string;

  beforeAll(async () => {
    h = await startAdmin();
    admin = await signedIn(h, 'admin1');
    productId = (await createProduct(h, admin, 'prod')).id;
    created = await createKey(h, admin, productId, { label: 'billing sync', expires_in_days: 30 });
    secret = created.key.split('_')[3]!;
  });
  afterAll(async () => {
    await h.close();
  });

  it('create returns the full key once, in the ADR-0004 format, with prefix = first part', () => {
    expect(created.key).toMatch(KEY_PATTERN);
    expect(created.key.startsWith(`${created.prefix}_`)).toBe(true);
    expect(created.prefix).toMatch(/^igw_prod_[A-Za-z0-9]{12}$/);
    expect(secret).toHaveLength(43);
  });

  it('S1: no later read returns the key or its secret part', async () => {
    const viewer = await signedIn(h, 'viewer1');
    for (const [who, url] of [
      [admin, `/api/products/${productId}/keys`],
      [admin, `/api/products/${productId}`],
      [admin, '/api/products'],
      [admin, `/api/audit?product_id=${productId}`],
      [admin, '/api/overview'],
      [viewer, `/api/products/${productId}/keys`],
    ] as const) {
      const res = await call(h, who, 'GET', url);
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).not.toContain(secret);
    }
    const keys = (await call(h, admin, 'GET', `/api/products/${productId}/keys`)).json<Record<string, unknown>[]>();
    expect(keys[0]).not.toHaveProperty('key');
    expect(keys[0]).not.toHaveProperty('key_hash');
    expect(keys[0]).toMatchObject({ prefix: created.prefix, label: 'billing sync', status: 'active', created_by: 'admin1' });
  });

  it('S1: the create response is not cacheable', async () => {
    const res = await call(h, admin, 'POST', `/api/products/${(await createProduct(h, admin)).id}/keys`, {});
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('S2: no column of the api_keys row contains the key or its secret', async () => {
    const { rows } = await h.owner.query<{ row: string }>('SELECT k::text AS row FROM api_keys k WHERE id = $1', [created.id]);
    expect(rows[0]!.row).not.toContain(secret);
    expect(rows[0]!.row).not.toContain(created.key);
  });

  it('S2: key_hash is HMAC-SHA256 with the pepper (not a plain hash of the key)', async () => {
    const { rows } = await h.owner.query<{ key_hash: Buffer }>('SELECT key_hash FROM api_keys WHERE id = $1', [created.id]);
    const stored = rows[0]!.key_hash;
    expect(stored.equals(createHmac('sha256', h.config.pepper).update(created.key).digest())).toBe(true);
    expect(stored.equals(createHash('sha256').update(created.key).digest())).toBe(false);
  });

  it('S2/T7: the audit log and the app logs do not contain the key', async () => {
    const { rows } = await h.owner.query<{ all: string }>(`SELECT string_agg(a::text, ' ') AS all FROM audit_events a`);
    expect(rows[0]!.all).not.toContain(secret);
    expect(h.logs()).not.toContain(secret);
  });
});
