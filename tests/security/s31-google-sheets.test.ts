/**
 * S31, Phase 6c (ADR-0013): Google Sheet connectors and change signals.
 * T1/T7: hook tokens are shown once, stored as an HMAC, never returned again,
 *   and are not interchangeable with API keys.
 * T9: only admins create or revoke hooks and sheet connectors.
 * T10: the data API can only queue a pull through connector_change_ping();
 *   it still cannot read connectors.
 * T12: the sheet is read with a read-only scope; header cells become safe
 *   names; a value that does not fit its published type fails the pull.
 * Plus the Google reader against a stand-in Google that checks the signed
 * service-account assertion.
 */
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSheetsReader, type SheetsReader } from '../../apps/puller/src/google';
import { executeRun, type PullerDeps } from '../../apps/puller/src/run';
import { call, createProduct, signedIn, startAdmin, type AdminHarness, type Signed } from '../helpers/admin';
import { get, seedProduct, startData, type DataHarness } from '../helpers/data';
import { expectRejected } from '../helpers/db';
import { startPuller, type PullerFixture } from '../helpers/puller';

/** A stand-in sheet: tab name -> rows (row 1 = header). */
function fakeSheets(tabs: Record<string, unknown[][]>): SheetsReader & { calls: { id: string; tabs: string[] }[] } {
  const calls: { id: string; tabs: string[] }[] = [];
  return {
    email: 'igw-reader@example-project.iam.gserviceaccount.com',
    calls,
    readTabs(id, names) {
      calls.push({ id, tabs: names });
      return Promise.resolve(names.map((tab) => ({ tab, values: tabs[tab] ?? [] })));
    },
  };
}

const SHEET_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-xy';

describe('S31 Google Sheet connectors', () => {
  let h: AdminHarness;
  let d: DataHarness;
  let admin: Signed;
  let viewer: Signed;
  let f: PullerFixture;
  let product: { id: string; name: string };
  let connectorId: string;
  let deps: PullerDeps;
  const sheet: Record<string, unknown[][]> = {
    'Sales Q3': [
      ['Region', 'Amount (IDR)', 'Closed on', 'Won?', 'Region'],
      ['Jakarta', 1500000, '2025-07-01', true, 'dup'],
      ['Medan', 250000.5, '2025-07-15', false, 'dup'],
      [],
      ['Bandung', 990000, '2025-08-02', true, 'dup'],
    ],
  };
  const reader = fakeSheets(sheet);

  async function pull(): Promise<{ status: string; error_message: string | null }> {
    const queued = await h.owner.query<{ id: string }>(`SELECT id FROM connector_runs WHERE connector_id = $1 AND status = 'queued'`, [connectorId]);
    let runId = queued.rows[0]?.id;
    if (!runId) {
      const res = await call(h, admin, 'POST', `/api/connectors/${connectorId}/run`);
      expect(res.statusCode, res.body).toBe(202);
      runId = res.json<{ id: string }>().id;
    }
    await h.owner.query(`UPDATE connector_runs SET status = 'running' WHERE id = $1`, [runId]);
    await executeRun(deps, runId, connectorId);
    return (await h.owner.query<{ status: string; error_message: string | null }>('SELECT status, error_message FROM connector_runs WHERE id = $1', [runId])).rows[0]!;
  }
  const ping = (token: string | null) =>
    d.app.inject({ method: 'POST', url: '/v1/hooks/sheet-change', headers: token ? { authorization: `Bearer ${token}` } : {} });

  beforeAll(async () => {
    h = await startAdmin();
    d = await startData();
    admin = await signedIn(h, 'admin1');
    viewer = await signedIn(h, 'viewer1');
    f = await startPuller(h.owner, h.config.encryptionKey);
    deps = { ...f.deps, sheets: reader };
    product = await createProduct(h, admin);
  }, 60_000);
  afterAll(async () => {
    await f.close();
    await d.close();
    await h.close();
  });

  it('only admins save a sheet connector; the link becomes the sheet id; tab names become safe table names', async () => {
    const body = { kind: 'google_sheet', spreadsheet: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0`, tabs: ['Sales Q3'] };
    expect((await call(h, viewer, 'PUT', `/api/products/${product.id}/connector`, body)).statusCode).toBe(403);
    for (const bad of [
      { ...body, spreadsheet: 'https://evil.example/spreadsheets/d/' + SHEET_ID },
      { ...body, spreadsheet: "x'; drop table connectors; --" },
      { ...body, tabs: [] },
      { ...body, tabs: ['A b', 'a-b'] }, // both become a_b
    ]) {
      expect((await call(h, admin, 'PUT', `/api/products/${product.id}/connector`, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    const res = await call(h, admin, 'PUT', `/api/products/${product.id}/connector`, body);
    expect(res.statusCode, res.body).toBe(200);
    const c = res.json<{ id: string; kind: string; spreadsheet_id: string; tables: string[]; sheet_tabs: unknown; password_set: boolean; hook: unknown }>();
    expect(c).toMatchObject({ kind: 'google_sheet', spreadsheet_id: SHEET_ID, tables: ['sales_q3'], sheet_tabs: [{ tab: 'Sales Q3', table: 'sales_q3' }], password_set: false, hook: null });
    connectorId = c.id;
  });

  it('a pull reads the tab read-only into landing, with safe column names and no empty rows', async () => {
    const run = await pull();
    expect(run, JSON.stringify(run)).toMatchObject({ status: 'succeeded' });
    expect(reader.calls.at(-1)).toEqual({ id: SHEET_ID, tabs: ['Sales Q3'] });
    const { rows } = await h.owner.query<{ landing_table: string; columns: { name: string; type: string }[]; row_count: number }>(
      'SELECT landing_table, columns, row_count FROM landing_tables WHERE connector_id = $1', [connectorId]);
    expect(rows[0]!.columns.map((c) => c.name)).toEqual(['region', 'amount_idr', 'closed_on', 'won', 'region_2']);
    expect(rows[0]!.row_count).toBe(3);
    const landing = await f.landing.query(`SELECT region, amount_idr, won FROM ${rows[0]!.landing_table} ORDER BY region`);
    expect(landing.rows).toEqual([
      { region: 'Bandung', amount_idr: '990000', won: 'true' },
      { region: 'Jakarta', amount_idr: '1500000', won: 'true' },
      { region: 'Medan', amount_idr: '250000.5', won: 'false' },
    ]);
  });

  it('text columns can be published as numbers/dates; the data API sums them; a bad cell fails the pull and says where', async () => {
    const landingTable = (await h.owner.query<{ t: string }>('SELECT landing_table AS t FROM landing_tables WHERE connector_id = $1', [connectorId])).rows[0]!.t;
    const lt = await call(h, admin, 'GET', '/api/landing-tables');
    const cols = lt.json<{ landing_table: string; columns: { name: string; allowed_kinds: string[] }[] }[]>().find((x) => x.landing_table === landingTable)!.columns;
    expect(cols.find((c) => c.name === 'amount_idr')!.allowed_kinds).toContain('numeric');
    const name = `sheet_${Date.now().toString(36)}`;
    const res = await call(h, admin, 'POST', '/api/datasets', {
      name, description: 'Sales from the team sheet (synthetic)', landing_table: landingTable,
      columns: ['region', 'amount_idr', 'closed_on', 'won'], kinds: { amount_idr: 'numeric', closed_on: 'date', won: 'boolean' },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(await pull()).toMatchObject({ status: 'succeeded' });

    const p = await seedProduct(d, { scopes: [`read:dataset.${name}`], rateLimit: 1000 });
    const agg = await get(d, `/v1/datasets/${name}?sum=amount_idr&count=1&f.won=true&f.closed_on.gte=2025-07-01`, p.key);
    expect(agg.statusCode, agg.body).toBe(200);
    expect(agg.json<{ rows: unknown[] }>().rows).toEqual([{ sum_amount_idr: '2490000', row_count: 2 }]);

    // Someone types text into the number column: the pull fails, names the cell, and the old rows stay served.
    sheet['Sales Q3']![2]![1] = 'n/a';
    const failed = await pull();
    expect(failed.status).toBe('failed');
    expect(failed.error_message).toMatch(/row 3, column amount_idr: "n\/a" is not a valid numeric/);
    expect((await get(d, `/v1/datasets/${name}?count=1`, p.key)).json<{ rows: { row_count: number }[] }>().rows[0]!.row_count).toBe(3);
    sheet['Sales Q3']![2]![1] = 250000.5;
  });

  describe('change signal', () => {
    let token: string;

    it('only admins create a hook; the token is shown once and only its HMAC is stored', async () => {
      expect((await call(h, viewer, 'POST', `/api/connectors/${connectorId}/change-hook`)).statusCode).toBe(403);
      const res = await call(h, admin, 'POST', `/api/connectors/${connectorId}/change-hook`);
      expect(res.statusCode, res.body).toBe(201);
      const hook = res.json<{ token: string; prefix: string; url: string }>();
      token = hook.token;
      expect(token).toMatch(/^igw_hook_[A-Za-z0-9]{12}_[A-Za-z0-9]{43}$/);
      expect(hook.url).toMatch(/\/v1\/hooks\/sheet-change$/);
      const read = await call(h, admin, 'GET', `/api/products/${product.id}/connector`);
      expect(read.body).not.toContain(token.split('_')[3]);
      expect(read.json<{ hook: { prefix: string } }>().hook.prefix).toBe(hook.prefix);
      const stored = await h.owner.query(`SELECT 1 FROM connectors WHERE id = $1 AND hook_hash IS NOT NULL AND position($2::bytea in hook_hash) = 0`, [connectorId, Buffer.from(token)]);
      expect(stored.rowCount).toBe(1);
      const audit = await h.owner.query<{ details: string }>(`SELECT details::text FROM audit_events WHERE action = 'connector.hook_create' AND target_id = $1`, [connectorId]);
      expect(audit.rows[0]!.details).not.toContain(token.split('_')[3]);
    });

    it('a valid signal queues one pull; more signals during it coalesce into one follow-up pull', async () => {
      await h.owner.query(`DELETE FROM connector_runs WHERE connector_id = $1 AND status = 'queued'`, [connectorId]);
      const first = await ping(token);
      expect(first.statusCode, first.body).toBe(202);
      expect(first.json()).toEqual({ status: 'queued' });
      for (let i = 0; i < 3; i++) expect((await ping(token)).json()).toEqual({ status: 'coalesced' });
      const active = await h.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM connector_runs WHERE connector_id = $1 AND status IN ('queued', 'running')`, [connectorId]);
      expect(active.rows[0]!.n).toBe(1);
      expect(await pull()).toMatchObject({ status: 'succeeded' });
      // The edits that came in meanwhile get exactly one more pull.
      const next = await h.owner.query<{ requested_by: string }>(`SELECT requested_by FROM connector_runs WHERE connector_id = $1 AND status = 'queued'`, [connectorId]);
      expect(next.rows).toEqual([{ requested_by: 'sheet-change' }]);
      expect(await pull()).toMatchObject({ status: 'succeeded' });
      const none = await h.owner.query(`SELECT 1 FROM connector_runs WHERE connector_id = $1 AND status = 'queued'`, [connectorId]);
      expect(none.rowCount).toBe(0);
    });

    it('wrong, malformed or swapped tokens are one uniform 401 and queue nothing', async () => {
      const apiKey = (await seedProduct(d)).key;
      const tampered = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
      for (const bad of [null, 'nope', tampered, apiKey, `igw_hook_${'A'.repeat(12)}_${'B'.repeat(43)}`]) {
        const res = await ping(bad);
        expect(res.statusCode, String(bad)).toBe(401);
        expect(res.json<{ error: { message: string } }>().error.message).toBe('Missing or invalid hook token.');
      }
      // A hook token is not an API key either.
      expect((await get(d, '/v1/datasets', token)).statusCode).toBe(401);
      const queued = await h.owner.query(`SELECT 1 FROM connector_runs WHERE connector_id = $1 AND status = 'queued'`, [connectorId]);
      expect(queued.rowCount).toBe(0);
      expect(d.logs()).not.toContain(token.split('_')[3]);
    });

    it('signals are audited with the prefix only; a disabled product or revoked hook is refused', async () => {
      const audit = await h.owner.query<{ actor_id: string; details: { result: string } }>(
        `SELECT actor_id, details FROM audit_events WHERE action = 'connector.change_signal' AND target_id = $1 ORDER BY id DESC LIMIT 1`, [connectorId]);
      expect(audit.rows[0]!.actor_id).toMatch(/^igw_hook_[A-Za-z0-9]{12}$/);

      await h.owner.query('UPDATE products SET disabled_at = now() WHERE id = $1', [product.id]);
      expect((await ping(token)).statusCode).toBe(401);
      await h.owner.query('UPDATE products SET disabled_at = NULL WHERE id = $1', [product.id]);

      expect((await call(h, viewer, 'POST', `/api/connectors/${connectorId}/change-hook/revoke`)).statusCode).toBe(403);
      expect((await call(h, admin, 'POST', `/api/connectors/${connectorId}/change-hook/revoke`)).statusCode).toBe(200);
      expect((await ping(token)).statusCode).toBe(401);
    });

    it('database: the data role can call the ping function but still cannot read connectors; nobody else can call it', async () => {
      await h.owner.query('BEGIN');
      try {
        await h.owner.query('SET LOCAL ROLE igw_data');
        await expectRejected(h.owner, 'SELECT hook_hash FROM connectors', [], /permission denied/);
        const r = await h.owner.query<{ result: string }>(`SELECT result FROM connector_change_ping('AAAAAAAAAAAA', '\\x00'::bytea)`);
        expect(r.rows[0]!.result).toBe('denied');
        await h.owner.query('RESET ROLE');
        for (const role of ['igw_admin', 'igw_puller', 'igw_explorer']) {
          await h.owner.query(`SET LOCAL ROLE ${role}`);
          await expectRejected(h.owner, `SELECT * FROM connector_change_ping('AAAAAAAAAAAA', '\\x00'::bytea)`, [], /permission denied|does not exist/);
          await h.owner.query('RESET ROLE');
        }
      } finally {
        await h.owner.query('ROLLBACK');
      }
    });

    it('a database connector cannot get a hook', async () => {
      const p = await createProduct(h, admin);
      const res = await call(h, admin, 'PUT', `/api/products/${p.id}/connector`, {
        host: f.conn.host, port: f.conn.port, database: f.conn.database, ssl: f.conn.ssl,
        username: f.reader.username, password: f.reader.password, tables: ['orders'],
      });
      expect((await call(h, admin, 'POST', `/api/connectors/${res.json<{ id: string }>().id}/change-hook`)).statusCode).toBe(404);
    });
  });
});

describe('S31 Google reader (stand-in Google)', () => {
  it('signs a read-only service-account assertion, quotes tab names, and maps refusals to plain messages', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const seen: { assertion?: Record<string, unknown>; verified?: boolean; ranges?: string[]; auth?: string | undefined } = {};
    let sheetsStatus = 200;
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/token') {
          const a = new URLSearchParams(body).get('assertion')!;
          const [hd, pl, sig] = a.split('.');
          seen.verified = createVerify('RSA-SHA256').update(`${hd}.${pl}`).verify(publicKey, Buffer.from(sig!, 'base64url'));
          seen.assertion = JSON.parse(Buffer.from(pl!, 'base64url').toString()) as Record<string, unknown>;
          return res.end(JSON.stringify({ access_token: 'ya29.test', expires_in: 3600 }));
        }
        const u = new URL(req.url!, 'http://x');
        seen.ranges = u.searchParams.getAll('ranges');
        seen.auth = req.headers.authorization;
        res.statusCode = sheetsStatus;
        res.end(JSON.stringify({ valueRanges: [{ values: [['a'], ['1']] }, {}] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const reader = createSheetsReader(JSON.stringify({ client_email: 'reader@p.iam.gserviceaccount.com', private_key: pem, token_uri: 'https://evil.example/token' }), {
        sheetsBase: base, tokenUri: `${base}/token`,
      });
      const out = await reader.readTabs(SHEET_ID, ["Bob's tab", 'Empty']);
      expect(out).toEqual([{ tab: "Bob's tab", values: [['a'], ['1']] }, { tab: 'Empty', values: [] }]);
      expect(seen.verified).toBe(true);
      expect(seen.assertion).toMatchObject({ iss: 'reader@p.iam.gserviceaccount.com', scope: 'https://www.googleapis.com/auth/spreadsheets.readonly', aud: `${base}/token` });
      expect(seen.ranges).toEqual(["'Bob''s tab'", "'Empty'"]);
      expect(seen.auth).toBe('Bearer ya29.test');
      sheetsStatus = 403;
      await expect(reader.readTabs(SHEET_ID, ['x'])).rejects.toThrow('not shared with reader@p.iam.gserviceaccount.com');
      sheetsStatus = 404;
      await expect(reader.readTabs(SHEET_ID, ['x'])).rejects.toThrow('Spreadsheet not found');
    } finally {
      server.close();
    }
    expect(() => createSheetsReader('not json')).toThrow('not valid JSON');
  });
});
