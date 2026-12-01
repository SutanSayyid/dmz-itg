/**
 * S18 / threat T5 (repudiation): audit_events is append-only.
 * UPDATE, DELETE and TRUNCATE must fail for every role, including the table
 * owner and the admin-api role.
 */
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectMigrated, expectRejected } from '../helpers/db';

describe('S18 audit_events is append-only', () => {
  let client: pg.Client;
  let id: string;

  beforeAll(async () => {
    client = await connectMigrated();
  });
  afterAll(async () => {
    await client.end();
  });

  beforeEach(async () => {
    await client.query('BEGIN');
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO audit_events (actor_type, actor_id, action, target_type, target_id, details)
       VALUES ('admin', 'admin1', 'key.revoke', 'api_key', 'k1', '{"reason":"test"}') RETURNING id`,
    );
    id = rows[0]!.id;
  });
  afterEach(async () => {
    await client.query('ROLLBACK');
  });

  for (const role of ['owner', 'igw_admin', 'igw_data', 'igw_puller'] as const) {
    describe(`as ${role}`, () => {
      beforeEach(async () => {
        if (role !== 'owner') await client.query(`SET LOCAL ROLE ${role}`);
      });

      it('refuses UPDATE', async () => {
        await expectRejected(client, `UPDATE audit_events SET actor_id = 'someone-else' WHERE id = $1`, [id],
          /append-only|permission denied/);
      });

      it('refuses DELETE', async () => {
        await expectRejected(client, 'DELETE FROM audit_events WHERE id = $1', [id], /append-only|permission denied/);
      });

      it('refuses TRUNCATE', async () => {
        await expectRejected(client, 'TRUNCATE audit_events', [], /append-only|permission denied/);
      });
    });
  }

  it('the trigger itself blocks the owner (not just missing grants)', async () => {
    await expectRejected(client, 'DELETE FROM audit_events WHERE id = $1', [id],
      /audit_events is append-only: DELETE is not allowed/);
  });

  it('the row is unchanged after all attempts', async () => {
    const { rows } = await client.query<{ actor_id: string }>('SELECT actor_id FROM audit_events WHERE id = $1', [id]);
    expect(rows).toEqual([{ actor_id: 'admin1' }]);
  });
});
