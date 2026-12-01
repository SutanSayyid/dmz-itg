/**
 * S23 / threat T10: a compromised data-api (DB role igw_data) must not be able
 * to change keys, scopes or products. It may only read what it needs, update
 * api_keys.last_used_at and append audit events.
 * (Database-level half of S23; Phase 3 adds the app-level checks.)
 */
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectMigrated, expectRejected, insertProduct } from '../helpers/db';

describe('S23 igw_data role cannot modify admin data', () => {
  let client: pg.Client;
  let productId: string;
  let keyId: string;

  beforeAll(async () => {
    client = await connectMigrated();
  });
  afterAll(async () => {
    await client.end();
  });

  beforeEach(async () => {
    await client.query('BEGIN');
    productId = await insertProduct(client, 's23-product');
    await client.query(
      `INSERT INTO product_scopes (product_id, scope, granted_by) VALUES ($1, 'read:dataset.sales_summary', 'test')`,
      [productId],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO api_keys (product_id, key_id, prefix, key_hash, expires_at, created_by)
       VALUES ($1, 'AbC123xYz789', 'igw_dev_AbC123xYz789', decode(repeat('00', 32), 'hex'), now() + interval '30 days', 'test')
       RETURNING id`,
      [productId],
    );
    keyId = rows[0]!.id;
    await client.query('SET LOCAL ROLE igw_data');
  });
  afterEach(async () => {
    await client.query('ROLLBACK');
  });

  const denied = /permission denied/;

  it('cannot UPDATE products', async () => {
    await expectRejected(client, 'UPDATE products SET rate_limit_per_min = 10000 WHERE id = $1', [productId], denied);
  });

  it('cannot UPDATE or INSERT or DELETE product_scopes', async () => {
    await expectRejected(client, `UPDATE product_scopes SET scope = 'read:dataset.other' WHERE product_id = $1`,
      [productId], denied);
    await expectRejected(client,
      `INSERT INTO product_scopes (product_id, scope, granted_by) VALUES ($1, 'read:dataset.other', 'x')`,
      [productId], denied);
    await expectRejected(client, 'DELETE FROM product_scopes WHERE product_id = $1', [productId], denied);
  });

  it('cannot change api_keys status, hash or expiry, or create keys', async () => {
    await expectRejected(client, `UPDATE api_keys SET status = 'active', revoked_at = NULL WHERE id = $1`, [keyId], denied);
    await expectRejected(client, `UPDATE api_keys SET expires_at = now() + interval '80 days' WHERE id = $1`, [keyId], denied);
    await expectRejected(client,
      `INSERT INTO api_keys (product_id, key_id, prefix, key_hash, expires_at, created_by)
       VALUES ($1, 'ZZZ123xYz789', 'igw_dev_ZZZ123xYz789', decode(repeat('00', 32), 'hex'), now() + interval '1 day', 'x')`,
      [productId], denied);
  });

  it('cannot read connectors (credentials)', async () => {
    await expectRejected(client, 'SELECT * FROM connectors', [], denied);
  });

  it('cannot read or forge admin sessions or login states', async () => {
    await expectRejected(client, 'SELECT * FROM admin_sessions', [], denied);
    await expectRejected(client, 'SELECT * FROM oidc_login_states', [], denied);
    await expectRejected(client,
      `INSERT INTO admin_sessions (id_hash, user_sub, username, roles, csrf_token, expires_at)
       VALUES (decode(repeat('00', 32), 'hex'), 'x', 'x', ARRAY['admin'], repeat('x', 43), now() + interval '1 hour')`,
      [], denied);
  });

  it('cannot read the audit log', async () => {
    await expectRejected(client, 'SELECT * FROM audit_events', [], denied);
  });

  it('CAN do what the data API needs', async () => {
    const r = await client.query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [keyId]);
    expect(r.rowCount).toBe(1);
    const scopes = await client.query('SELECT scope FROM product_scopes WHERE product_id = $1', [productId]);
    expect(scopes.rowCount).toBe(1);
    const audit = await client.query(
      `INSERT INTO audit_events (actor_type, actor_id, action) VALUES ('key', 'igw_dev_AbC123xYz789', 'api.read')`,
    );
    expect(audit.rowCount).toBe(1);
  });
});
