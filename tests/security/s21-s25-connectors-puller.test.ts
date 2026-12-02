/**
 * Pull connectors and the puller (US-10), threats T7 and T12:
 * S21 no API response or audit entry ever contains a connector password;
 * S25 the puller copies only the listed tables and refuses a user that can write.
 * Also: hostile column types never reach landing DDL; failed runs leak no password.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decryptSecret } from '@igw/core';
import { claimNextRun, executeRun, productSlug } from '../../apps/puller/src/run';
import { call, createProduct, signedIn, startAdmin, type AdminHarness, type Signed } from '../helpers/admin';
import { startPuller, type PullerFixture } from '../helpers/puller';

describe('connectors and puller', () => {
  let h: AdminHarness;
  let admin: Signed;
  let viewer: Signed;
  let f: PullerFixture;

  beforeAll(async () => {
    h = await startAdmin();
    admin = await signedIn(h, 'admin1');
    viewer = await signedIn(h, 'viewer1');
    f = await startPuller(h.owner, h.config.encryptionKey);
  });
  afterAll(async () => {
    await f.close();
    await h.close();
  });

  async function connector(tables: string[], login = f.reader, extra: Record<string, unknown> = {}) {
    const p = await createProduct(h, admin);
    const res = await call(h, admin, 'PUT', `/api/products/${p.id}/connector`, {
      host: f.conn.host, port: f.conn.port, database: f.conn.database, ssl: f.conn.ssl,
      username: login.username, password: login.password, tables, ...extra,
    });
    if (res.statusCode !== 200) throw new Error(`connector: ${res.statusCode} ${res.body}`);
    return { product: p, connector: res.json<{ id: string }>(), body: res.body };
  }

  async function runNow(connectorId: string) {
    const res = await call(h, admin, 'POST', `/api/connectors/${connectorId}/run`);
    expect(res.statusCode).toBe(202);
    const runId = res.json<{ id: string }>().id;
    const outcome = await executeRun(f.deps, runId, connectorId);
    const { rows } = await h.owner.query<{ status: string; rows_copied: string; error_message: string | null }>(
      'SELECT status, rows_copied, error_message FROM connector_runs WHERE id = $1', [runId]);
    return { runId, outcome, run: rows[0]! };
  }

  const landingTables = async (slug: string) =>
    (await f.landing.query<{ t: string }>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE $1 ORDER BY 1`, [`${slug}__%`])).rows.map((r) => r.t);

  describe('S21 the password is write-only', () => {
    it('never comes back from save, read, runs or audit, and is stored encrypted and bound to its connector', async () => {
      const { product, connector: c, body } = await connector(['orders']);
      const secret = f.reader.password;
      expect(body).not.toContain(secret);
      expect(JSON.parse(body)).toMatchObject({ password_set: true, username: f.reader.username, tables: ['orders'] });
      expect(JSON.parse(body)).not.toHaveProperty('password');
      expect(JSON.parse(body)).not.toHaveProperty('password_encrypted');

      for (const who of [admin, viewer]) {
        const res = await call(h, who, 'GET', `/api/products/${product.id}/connector`);
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toContain(secret);
      }
      await runNow(c.id);
      for (const url of [`/api/connectors/${c.id}/runs`, `/api/audit?product_id=${product.id}`]) {
        expect((await call(h, admin, 'GET', url)).body, url).not.toContain(secret);
      }

      const { rows } = await h.owner.query<{ blob: Buffer; row: string }>('SELECT password_encrypted AS blob, c::text AS row FROM connectors c WHERE id = $1', [c.id]);
      expect(rows[0]!.row).not.toContain(secret);
      expect(rows[0]!.blob.includes(Buffer.from(secret))).toBe(false);
      expect(decryptSecret(h.config.encryptionKey, rows[0]!.blob, c.id)).toBe(secret);
      expect(() => decryptSecret(h.config.encryptionKey, rows[0]!.blob, '00000000-0000-0000-0000-000000000000')).toThrow();
      const tampered = Buffer.from(rows[0]!.blob);
      tampered[tampered.length - 1]! ^= 1;
      expect(() => decryptSecret(h.config.encryptionKey, tampered, c.id)).toThrow();
      expect(h.logs()).not.toContain(secret);
    });

    it('saving without a password keeps the stored one; a new connector needs one', async () => {
      const { product, connector: c } = await connector(['orders']);
      const before = await h.owner.query<{ blob: Buffer }>('SELECT password_encrypted AS blob FROM connectors WHERE id = $1', [c.id]);
      const res = await call(h, admin, 'PUT', `/api/products/${product.id}/connector`, {
        host: f.conn.host, port: f.conn.port, database: f.conn.database, ssl: f.conn.ssl, username: f.reader.username, tables: ['orders'], schedule_minutes: 60,
      });
      expect(res.statusCode).toBe(200);
      const after = await h.owner.query<{ blob: Buffer }>('SELECT password_encrypted AS blob FROM connectors WHERE id = $1', [c.id]);
      expect(after.rows[0]!.blob.equals(before.rows[0]!.blob)).toBe(true);

      const fresh = await createProduct(h, admin);
      const noPw = await call(h, admin, 'PUT', `/api/products/${fresh.id}/connector`, {
        host: f.conn.host, database: f.conn.database, username: f.reader.username, tables: ['orders'],
      });
      expect(noPw.statusCode).toBe(400);
    });

    it('input is validated and viewers cannot change or run connectors', async () => {
      const p = await createProduct(h, admin);
      for (const bad of [
        { host: 'https://db.example.com' },
        { host: 'db.example.com:5432' },
        { tables: ['Orders'] },
        { tables: ['orders; drop table x'] },
        { tables: [] },
        { username: "x' OR '1'='1" },
      ]) {
        const res = await call(h, admin, 'PUT', `/api/products/${p.id}/connector`, {
          host: 'db.example.com', database: 'product_a', username: 'reader', password: 'x'.repeat(30), tables: ['orders'], ...bad,
        });
        expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      }
      const { connector: c } = await connector(['orders']);
      expect((await call(h, viewer, 'POST', `/api/connectors/${c.id}/run`)).statusCode).toBe(403);
      expect((await call(h, viewer, 'PUT', `/api/products/${p.id}/connector`, { host: 'x' })).statusCode).toBe(403);
    });

    it('only one queued or running run at a time; Run now on a queued run starts that same run', async () => {
      const { connector: c } = await connector(['orders']);
      const first = await call(h, admin, 'POST', `/api/connectors/${c.id}/run`);
      expect(first.statusCode).toBe(202);
      const again = await call(h, admin, 'POST', `/api/connectors/${c.id}/run`);
      expect(again.statusCode).toBe(202);
      expect(again.json<{ id: string }>().id).toBe(first.json<{ id: string }>().id);
      const n = await h.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM connector_runs WHERE connector_id = $1`, [c.id]);
      expect(n.rows[0]!.n).toBe(1);
      await h.owner.query(`UPDATE connector_runs SET status = 'running' WHERE connector_id = $1`, [c.id]);
      expect((await call(h, admin, 'POST', `/api/connectors/${c.id}/run`)).statusCode).toBe(409);
      await h.owner.query(`UPDATE connector_runs SET status = 'failed', finished_at = now() WHERE connector_id = $1`, [c.id]);
    });
  });

  describe('S25 the puller copies only contracted tables, read-only', () => {
    it('copies the listed table into <product>__<table> with _loaded_at and _run_id, and nothing else', async () => {
      const { product, connector: c } = await connector(['orders']);
      const { runId, outcome, run } = await runNow(c.id);
      expect(outcome).toBe('succeeded');
      expect(Number(run.rows_copied)).toBe(25);
      const slug = productSlug(product.name);
      expect(await landingTables(slug)).toEqual([`${slug}__orders`]);
      const { rows } = await f.landing.query<{ n: number; runs: string[]; total: string }>(
        `SELECT count(*)::int AS n, array_agg(DISTINCT _run_id::text) AS runs, sum(amount)::text AS total FROM ${`"${slug}__orders"`}`,
      );
      expect(rows[0]).toMatchObject({ n: 25, runs: [runId] });
      const source = await f.product.query<{ total: string }>('SELECT sum(amount)::text AS total FROM orders');
      expect(rows[0]!.total).toBe(source.rows[0]!.total); // values round-trip exactly

      // A second run replaces the rows instead of duplicating them.
      const second = await runNow(c.id);
      const again = await f.landing.query<{ n: number; runs: string[] }>(`SELECT count(*)::int AS n, array_agg(DISTINCT _run_id::text) AS runs FROM "${slug}__orders"`);
      expect(again.rows[0]).toEqual({ n: 25, runs: [second.runId] });
    });

    it('refuses a connector user that can write to a contracted table, and copies nothing', async () => {
      const { product, connector: c } = await connector(['orders'], f.writer);
      const { outcome, run } = await runNow(c.id);
      expect(outcome).toBe('failed');
      expect(run.error_message).toMatch(/can write to orders/);
      expect(await landingTables(productSlug(product.name))).toEqual([]);
      const writes = await f.product.query<{ n: number }>('SELECT count(*)::int AS n FROM orders');
      expect(writes.rows[0]!.n).toBe(25);
    });

    it('refuses a hostile column type instead of putting it into landing DDL', async () => {
      const { product, connector: c } = await connector(['weird']);
      const { outcome, run } = await runNow(c.id);
      expect(outcome).toBe('failed');
      expect(run.error_message).toMatch(/Unsupported column type in weird\.payload/);
      expect(await landingTables(productSlug(product.name))).toEqual([]);
    });

    it('fails cleanly on a missing table and never echoes the password', async () => {
      const { connector: c } = await connector(['does_not_exist']);
      const missing = await runNow(c.id);
      expect(missing.run.error_message).toMatch(/does not exist/);

      const wrong = await connector(['orders'], { username: f.reader.username, password: 'wrong-password-that-is-long-enough-123' });
      const r = await runNow(wrong.connector.id);
      expect(r.outcome).toBe('failed');
      expect(r.run.error_message).not.toContain('wrong-password-that-is-long-enough-123');
    });

    it('scheduled connectors are queued and claimed by the worker loop', async () => {
      // Clear anything queued by earlier tests so the claim is ours.
      await h.owner.query(`UPDATE connector_runs SET status = 'failed', finished_at = now(), error_message = 'test cleanup' WHERE status IN ('queued', 'running')`);
      const { connector: c } = await connector(['orders'], f.reader, { schedule_minutes: 5, enabled: true });
      const claimed = await claimNextRun(f.deps.gateway);
      expect(claimed?.connectorId).toBe(c.id);
      expect(await executeRun(f.deps, claimed!.runId, claimed!.connectorId)).toBe('succeeded');
      expect(await claimNextRun(f.deps.gateway)).toBeNull(); // not due again for 5 minutes
      await h.owner.query(`UPDATE connectors SET enabled = false WHERE id = $1`, [c.id]);
    });

    it('a run cut off mid-way (still "running" after 10 minutes) is failed, so it cannot block its connector', async () => {
      const { connector: c } = await connector(['orders']);
      const { rows } = await h.owner.query<{ id: string }>(
        `INSERT INTO connector_runs (connector_id, status, requested_by, started_at) VALUES ($1, 'running', 'test', now() - interval '11 minutes') RETURNING id`,
        [c.id],
      );
      await claimNextRun(f.deps.gateway);
      const after = await h.owner.query<{ status: string; error_message: string }>('SELECT status, error_message FROM connector_runs WHERE id = $1', [rows[0]!.id]);
      expect(after.rows[0]).toMatchObject({ status: 'failed' });
      expect(after.rows[0]!.error_message).toMatch(/did not finish/);
      // The connector can run again.
      expect((await call(h, admin, 'POST', `/api/connectors/${c.id}/run`)).statusCode).toBe(202);
    });
  });
});
