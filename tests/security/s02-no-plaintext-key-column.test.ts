/**
 * S2 / threat T1 (schema half): api_keys has no column that could hold the
 * full key. key_hash is exactly 32 bytes (HMAC-SHA256) and the only text
 * columns are short, display-safe values constrained by CHECKs.
 * Phase 2 adds the behavioural half: generate a key and search the table for it.
 */
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectMigrated, expectRejected, insertProduct } from '../helpers/db';

describe('S2 api_keys cannot store a plaintext key (schema)', () => {
  let client: pg.Client;

  beforeAll(async () => {
    client = await connectMigrated();
  });
  afterAll(async () => {
    await client.end();
  });
  beforeEach(async () => {
    await client.query('BEGIN');
  });
  afterEach(async () => {
    await client.query('ROLLBACK');
  });

  it('has exactly the expected columns', async () => {
    const { rows } = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'api_keys' ORDER BY column_name`,
    );
    // If this fails because you added a column, check it can never hold a key, then update the list.
    expect(rows.map((r) => r.column_name)).toEqual(
      [
        'created_at', 'created_by', 'expires_at', 'id', 'key_hash', 'key_id', 'label', 'last_used_at',
        'prefix', 'product_id', 'revoke_reason', 'revoked_at', 'revoked_by', 'status',
      ].sort(),
    );
  });

  it('rejects a prefix or key_id that is longer than the public part', async () => {
    const productId = await insertProduct(client, 's2-product');
    const fullKey = 'igw_dev_AbC123xYz789_' + 'x'.repeat(43);
    await expectRejected(client,
      `INSERT INTO api_keys (product_id, key_id, prefix, key_hash, expires_at, created_by)
       VALUES ($1, 'AbC123xYz789', $2, decode(repeat('00', 32), 'hex'), now() + interval '1 day', 't')`,
      [productId, fullKey], /check constraint/);
    await expectRejected(client,
      `INSERT INTO api_keys (product_id, key_id, prefix, key_hash, expires_at, created_by)
       VALUES ($1, $2, 'igw_dev_AbC123xYz789', decode(repeat('00', 32), 'hex'), now() + interval '1 day', 't')`,
      [productId, fullKey], /check constraint/);
  });

  it('rejects a key_hash that is not 32 bytes (e.g. the raw key as bytes)', async () => {
    const productId = await insertProduct(client, 's2-product');
    await expectRejected(client,
      `INSERT INTO api_keys (product_id, key_id, prefix, key_hash, expires_at, created_by)
       VALUES ($1, 'AbC123xYz789', 'igw_dev_AbC123xYz789', convert_to($2, 'UTF8'), now() + interval '1 day', 't')`,
      [productId, 'igw_dev_AbC123xYz789_' + 'x'.repeat(43)], /check constraint/);
  });

  it('rejects an expiry longer than 90 days', async () => {
    const productId = await insertProduct(client, 's2-product');
    await expectRejected(client,
      `INSERT INTO api_keys (product_id, key_id, prefix, key_hash, expires_at, created_by)
       VALUES ($1, 'AbC123xYz789', 'igw_dev_AbC123xYz789', decode(repeat('00', 32), 'hex'), now() + interval '91 days', 't')`,
      [productId], /check constraint/);
  });
});
