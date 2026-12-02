import pg from 'pg';
import { COLUMN_NAME, TABLE_NAME, decryptSecret, safeName, storedValueFits, writeAudit, type ColumnKind } from '@igw/core';
import { SheetsError, type SheetsReader } from './google';

/**
 * One pull run (US-10, ADR-0005, T12/S25):
 *   1. connect OUT to the product database with the connector's read-only user,
 *      inside a READ ONLY transaction;
 *   2. refuse if that user is a superuser, owns a contracted table, or can
 *      write to one;
 *   3. read only the contracted tables (as text, so values round-trip exactly);
 *   4. replace landing.<product>__<table> in one transaction, adding
 *      _loaded_at and _run_id.
 * Identifiers are validated, then quoted; column types must match an
 * allowlist before they reach any DDL; every value is a bind parameter.
 */

export interface PullerDeps {
  gateway: pg.Pool; // as igw_puller_app
  landing: pg.Pool; // landing database writer
  encryptionKey: Buffer;
  /** Google Sheet connectors (ADR-0013): absent when GOOGLE_SERVICE_ACCOUNT_JSON is not set. */
  sheets?: SheetsReader;
  log?: (msg: string) => void;
}

const MAX_ROWS_PER_TABLE = 100_000;
/** Rows per landing INSERT: as many as fit well under Postgres's 65,535 bind parameters. */
const batchSize = (columns: number) => Math.max(1, Math.min(2000, Math.floor(30_000 / Math.max(1, columns))));
/** Column types the puller will recreate in landing. Anything else fails the run. */
const SAFE_TYPE =
  /^(smallint|integer|bigint|real|double precision|boolean|text|uuid|date|bytea|json|jsonb|timestamp with time zone|timestamp without time zone|time without time zone|numeric(\(\d{1,4},\d{1,4}\))?|character varying(\(\d{1,5}\))?|character(\(\d{1,5}\))?)$/;

class RunRefused extends Error {}

/** "Field Sales App" -> "field_sales_app" (landing table prefix). */
export function productSlug(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30);
  return /^[a-z]/.test(slug) ? slug : `p_${slug}`.slice(0, 30);
}

const q = (ident: string) => pg.escapeIdentifier(ident);

/** A run still "running" after this long was cut off (e.g. a function time limit) and is failed. */
export const STALE_RUN_MINUTES = 10;

/** Fail cut-off runs, turn due scheduled connectors into runs, then claim the oldest queued run. */
export async function claimNextRun(gateway: pg.Pool): Promise<{ runId: string; connectorId: string } | null> {
  // A run that never finished would otherwise block its connector forever (one active run each).
  await gateway.query(
    `UPDATE connector_runs SET status = 'failed', finished_at = now(),
            error_message = 'The run did not finish (stopped after ${STALE_RUN_MINUTES} minutes). Run it again; if it keeps happening, the table may be too large for one run.'
      WHERE status = 'running' AND started_at < now() - make_interval(mins => $1)`,
    [STALE_RUN_MINUTES],
  );
  await gateway.query(
    `INSERT INTO connector_runs (connector_id, status, requested_by)
     SELECT c.id, 'queued', 'schedule' FROM connectors c
      WHERE c.enabled AND c.schedule_minutes IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM connector_runs r WHERE r.connector_id = c.id
                         AND (r.status IN ('queued', 'running') OR r.started_at > now() - make_interval(mins => c.schedule_minutes)))
     ON CONFLICT DO NOTHING`,
  );
  const { rows } = await gateway.query<{ id: string; connector_id: string }>(
    `UPDATE connector_runs SET status = 'running', started_at = now()
      WHERE id = (SELECT id FROM connector_runs WHERE status = 'queued' ORDER BY started_at FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id, connector_id`,
  );
  const r = rows[0];
  return r ? { runId: r.id, connectorId: r.connector_id } : null;
}

export async function executeRun(deps: PullerDeps, runId: string, connectorId: string): Promise<'succeeded' | 'failed'> {
  const { gateway, landing, encryptionKey } = deps;
  const log = deps.log ?? (() => undefined);
  const { rows } = await gateway.query<{
    host: string; port: number; database: string; username: string; password_encrypted: Buffer;
    tables: string[]; ssl: boolean; product_id: string; product_name: string; disabled: boolean;
    kind: 'postgres' | 'google_sheet'; spreadsheet_id: string | null; sheet_tabs: { tab: string; table: string }[] | null;
  }>(
    `SELECT c.host, c.port, c.database, c.username, c.password_encrypted, c.tables, c.ssl,
            c.kind, c.spreadsheet_id, c.sheet_tabs,
            p.id AS product_id, p.name AS product_name, p.disabled_at IS NOT NULL AS disabled
       FROM connectors c JOIN products p ON p.id = c.product_id WHERE c.id = $1`,
    [connectorId],
  );
  const c = rows[0];
  let password = '';
  const copied: { table: string; landing_table: string; rows: number }[] = [];
  try {
    if (!c) throw new RunRefused('Connector no longer exists');
    if (c.disabled) throw new RunRefused('Product is disabled');
    for (const t of c.tables) if (!TABLE_NAME.test(t)) throw new RunRefused(`Invalid table name in connector: ${t}`);
    const slug = productSlug(c.product_name);
    const extracted: { table: string; columns: { name: string; type: string }[]; rows: (string | null)[][] }[] = [];

    if (c.kind === 'google_sheet') {
      // ---- 1-3 (sheets): read the listed tabs with the read-only service account
      if (!deps.sheets) throw new RunRefused('Google Sheets is not configured on this puller (GOOGLE_SERVICE_ACCOUNT_JSON).');
      extracted.push(...(await extractSheet(deps.sheets, c.spreadsheet_id!, c.sheet_tabs ?? [])));
    } else {
    password = decryptSecret(encryptionKey, c.password_encrypted, connectorId);

    // ---- 1-3: read from the product database, read-only -------------------
    const source = new pg.Client({
      host: c.host,
      port: c.port,
      database: c.database,
      user: c.username,
      password,
      ssl: c.ssl ? { rejectUnauthorized: true, servername: c.host } : false,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 60_000,
      application_name: 'igw-puller',
    });
    await source.connect();
    try {
      await source.query('BEGIN TRANSACTION READ ONLY');
      const me = await source.query<{ rolsuper: boolean }>('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
      if (me.rows[0]?.rolsuper) throw new RunRefused('Connector user is a superuser. Use a read-only user.');
      for (const table of c.tables) {
        const priv = await source.query<{ exists: boolean; owner: boolean; writable: boolean; readable: boolean }>(
          `SELECT to_regclass($1) IS NOT NULL AS exists,
                  COALESCE((SELECT tableowner = current_user FROM pg_tables WHERE schemaname = 'public' AND tablename = $2), false) AS owner,
                  CASE WHEN to_regclass($1) IS NULL THEN false ELSE
                    has_table_privilege(to_regclass($1), 'INSERT') OR has_table_privilege(to_regclass($1), 'UPDATE')
                    OR has_table_privilege(to_regclass($1), 'DELETE') OR has_table_privilege(to_regclass($1), 'TRUNCATE') END AS writable,
                  CASE WHEN to_regclass($1) IS NULL THEN false ELSE has_table_privilege(to_regclass($1), 'SELECT') END AS readable`,
          [`public.${table}`, table],
        );
        const p = priv.rows[0]!;
        if (!p.exists) throw new RunRefused(`Contracted table public.${table} does not exist`);
        if (p.owner || p.writable) throw new RunRefused(`Connector user can write to ${table}. A read-only user is required.`);
        if (!p.readable) throw new RunRefused(`Connector user cannot read ${table}`);

        const cols = await source.query<{ name: string; type: string }>(
          `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type
             FROM pg_attribute a WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
          [`public.${table}`],
        );
        for (const col of cols.rows) {
          if (!TABLE_NAME.test(col.name)) throw new RunRefused(`Unsupported column name in ${table}`);
          if (!SAFE_TYPE.test(col.type)) throw new RunRefused(`Unsupported column type in ${table}.${col.name}`);
        }
        const select = cols.rows.map((col) => `${q(col.name)}::text`).join(', ');
        const data = await source.query<string[]>({
          text: `SELECT ${select} FROM public.${q(table)} LIMIT ${MAX_ROWS_PER_TABLE + 1}`,
          rowMode: 'array',
        });
        if (data.rows.length > MAX_ROWS_PER_TABLE) throw new RunRefused(`${table} has more than ${MAX_ROWS_PER_TABLE} rows (MVP limit)`);
        extracted.push({ table, columns: cols.rows, rows: data.rows });
      }
      await source.query('COMMIT');
    } finally {
      await source.end().catch(() => undefined);
    }
    }

    // ---- 4: replace the landing tables in one transaction -----------------
    const lc = await landing.connect();
    try {
      await lc.query('BEGIN');
      for (const t of extracted) {
        const landingTable = `${slug}__${t.table}`;
        if (landingTable.length > 63) throw new RunRefused(`Landing table name too long: ${landingTable}`);
        const expected = [...t.columns, { name: '_loaded_at', type: 'timestamp with time zone' }, { name: '_run_id', type: 'uuid' }];
        const existing = await lc.query<{ name: string; type: string }>(
          `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a
            WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
          [`public.${landingTable}`],
        );
        if (existing.rows.length === 0) {
          const cols = expected.map((col) => `${q(col.name)} ${col.type} ${col.name.startsWith('_') ? 'NOT NULL' : ''}`).join(', ');
          await lc.query(`CREATE TABLE public.${q(landingTable)} (${cols})`);
        } else if (JSON.stringify(existing.rows) !== JSON.stringify(expected)) {
          throw new RunRefused(`Landing table ${landingTable} has a different shape than the source. Ask IT to migrate it.`);
        }
        await lc.query(`TRUNCATE public.${q(landingTable)}`);
        const names = expected.map((col) => q(col.name)).join(', ');
        const BATCH = batchSize(expected.length);
        for (let i = 0; i < t.rows.length; i += BATCH) {
          const batch = t.rows.slice(i, i + BATCH);
          const params: unknown[] = [];
          const tuples = batch.map((r) => {
            const values = [...r, null, runId];
            const ph = values.map((v, j) => {
              if (j === values.length - 2) return 'now()'; // _loaded_at
              params.push(v);
              return `$${params.length}`;
            });
            return `(${ph.join(', ')})`;
          });
          await lc.query(`INSERT INTO public.${q(landingTable)} (${names}) VALUES ${tuples.join(', ')}`, params);
        }
        copied.push({ table: t.table, landing_table: landingTable, rows: t.rows.length });
      }
      await lc.query('COMMIT');
    } catch (err) {
      await lc.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      lc.release();
    }

    // ---- 5: landing catalog + published datasets (Phase 6b, ADR-0012) -----
    const refreshed = await refreshCatalogAndPublished(gateway, {
      runId, connectorId, productId: c.product_id, slug, extracted,
    });

    const total = copied.reduce((s, x) => s + x.rows, 0);
    await gateway.query(
      `UPDATE connector_runs SET status = 'succeeded', finished_at = now(), rows_copied = $2, tables_copied = $3 WHERE id = $1`,
      [runId, total, JSON.stringify(copied)],
    );
    await writeAudit(gateway, {
      actorType: 'system', actorId: 'puller', action: 'connector.run', targetType: 'connector', targetId: connectorId,
      details: { product_id: c.product_id, run_id: runId, status: 'succeeded', rows: total, tables: copied, ...(refreshed.length ? { published: refreshed } : {}) },
    });
    log(`run ${runId}: copied ${total} rows (${copied.map((x) => x.landing_table).join(', ')})`);
    await queueFollowUp(gateway, connectorId);
    return 'succeeded';
  } catch (err) {
    // Sanitised: our own refusal text, or the driver message with the password removed, truncated.
    let message =
      err instanceof RunRefused || err instanceof SheetsError ? err.message : `Copy failed: ${err instanceof Error ? err.message : 'unknown error'}`;
    if (password) message = message.split(password).join('[redacted]');
    message = message.slice(0, 500);
    await gateway.query(`UPDATE connector_runs SET status = 'failed', finished_at = now(), error_message = $2 WHERE id = $1`, [runId, message]);
    await writeAudit(gateway, {
      actorType: 'system', actorId: 'puller', action: 'connector.run', targetType: 'connector', targetId: connectorId,
      details: { ...(c ? { product_id: c.product_id } : {}), run_id: runId, status: 'failed', error: message },
    });
    log(`run ${runId}: failed: ${message}`);
    await queueFollowUp(gateway, connectorId).catch(() => undefined);
    return 'failed';
  }
}

const PUBLISH_BATCH = 5000;

/**
 * After landing is committed: record what was loaded (landing_tables), then
 * replace the rows of every dataset published from those tables, all in one
 * gateway transaction. Only the columns the admin chose are copied; values
 * stay text (exactly as read) and are cast by the dataset definition on read.
 */
async function refreshCatalogAndPublished(
  gateway: pg.Pool,
  run: {
    runId: string;
    connectorId: string;
    productId: string;
    slug: string;
    extracted: { table: string; columns: { name: string; type: string }[]; rows: (string | null)[][] }[];
  },
): Promise<{ dataset: string; rows: number }[]> {
  const done: { dataset: string; rows: number }[] = [];
  const g = await gateway.connect();
  try {
    await g.query('BEGIN');
    // DDL and refreshes run as the group role, so data.* tables are owned by igw_puller
    // (any puller login can refresh them), not by one login.
    await g.query('SET LOCAL ROLE igw_puller');
    for (const t of run.extracted) {
      const landingTable = `${run.slug}__${t.table}`;
      await refreshDataTable(g, landingTable, t);
      await g.query(
        `INSERT INTO landing_tables (landing_table, product_id, connector_id, source_table, columns, row_count, run_id, loaded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (landing_table) DO UPDATE SET product_id = EXCLUDED.product_id, connector_id = EXCLUDED.connector_id,
           source_table = EXCLUDED.source_table, columns = EXCLUDED.columns, row_count = EXCLUDED.row_count,
           run_id = EXCLUDED.run_id, loaded_at = EXCLUDED.loaded_at`,
        [landingTable, run.productId, run.connectorId, t.table, JSON.stringify(t.columns), t.rows.length, run.runId],
      );
      const published = await g.query<{ name: string; column_kinds: { name: string; kind: ColumnKind }[] }>(
        `SELECT name, column_kinds FROM datasets WHERE kind = 'published' AND source_landing_table = $1`,
        [landingTable],
      );
      for (const d of published.rows) {
        const index = d.column_kinds.map((pc) => {
          const i = t.columns.findIndex((sc) => sc.name === pc.name);
          if (!COLUMN_NAME.test(pc.name) || i < 0) throw new RunRefused(`Published dataset ${d.name}: column ${pc.name} is no longer in ${landingTable}`);
          return { name: pc.name, kind: pc.kind, i };
        });
        // A text column published as a number, date, ... : every value must fit, or the run fails and says where.
        for (const x of index) {
          if (x.kind === 'text') continue;
          const bad = t.rows.findIndex((r) => !storedValueFits(x.kind, r[x.i] ?? null));
          if (bad >= 0) {
            const shown = String(t.rows[bad]![x.i]).slice(0, 40);
            throw new RunRefused(`Published dataset ${d.name}: row ${bad + 2}, column ${x.name}: "${shown}" is not a valid ${x.kind}. Fix the value, or republish the column as text.`);
          }
        }
        await g.query('DELETE FROM published.rows WHERE dataset = $1', [d.name]);
        for (let start = 0; start < t.rows.length; start += PUBLISH_BATCH) {
          const docs = t.rows.slice(start, start + PUBLISH_BATCH).map((r) => JSON.stringify(Object.fromEntries(index.map((x) => [x.name, r[x.i]]))));
          await g.query(
            `INSERT INTO published.rows (dataset, row_id, data)
             SELECT $1, $2::bigint + ord, doc FROM unnest($3::jsonb[]) WITH ORDINALITY AS u(doc, ord)`,
            [d.name, start, docs],
          );
        }
        done.push({ dataset: d.name, rows: t.rows.length });
      }
    }
    await g.query('COMMIT');
  } catch (err) {
    await g.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    g.release();
  }
  return done;
}

const MAX_SHEET_COLUMNS = 200;

/** A sheet cell as exact text: numbers and booleans as written, empty cells as NULL. */
function cellText(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : null;
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return JSON.stringify(v);
}

/**
 * Tabs -> landing tables. Row 1 is the header: each cell becomes a safe
 * lower-case column name (duplicates get _2, _3; blanks become column_N).
 * Every column is text in landing; an admin picks number/date/... per column
 * when publishing, and the refresh checks every value (ADR-0013).
 */
async function extractSheet(reader: SheetsReader, spreadsheetId: string, tabs: { tab: string; table: string }[]) {
  const read = await reader.readTabs(spreadsheetId, tabs.map((t) => t.tab));
  return read.map(({ tab, values }, i) => {
    const table = tabs[i]!.table;
    if (!TABLE_NAME.test(table)) throw new RunRefused(`Invalid table name for tab ${tab}`);
    const header = values[0] ?? [];
    if (header.length === 0) throw new RunRefused(`Tab "${tab}" is empty: row 1 must hold the column names.`);
    if (header.length > MAX_SHEET_COLUMNS) throw new RunRefused(`Tab "${tab}" has more than ${MAX_SHEET_COLUMNS} columns.`);
    const seen = new Map<string, number>();
    const columns = header.map((h, j) => {
      const base = safeName(cellText(h) ?? '', `column_${j + 1}`).slice(0, 55);
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      return { name: n === 1 ? base : `${base}_${n}`, type: 'text' };
    });
    const rows = values
      .slice(1)
      .map((r) => columns.map((_, j) => cellText(r[j])))
      .filter((r) => r.some((v) => v !== null));
    if (rows.length > MAX_ROWS_PER_TABLE) throw new RunRefused(`Tab "${tab}" has more than ${MAX_ROWS_PER_TABLE} rows (MVP limit).`);
    return { table, columns, rows };
  });
}

/**
 * A sheet edit that arrived while this pull was queued or running set
 * change_pending (connector_change_ping). Clear it and queue one more pull,
 * so the latest edits are never left behind; many edits still mean one pull.
 */
async function queueFollowUp(gateway: pg.Pool, connectorId: string): Promise<void> {
  const pending = await gateway.query('UPDATE connectors SET change_pending = false WHERE id = $1 AND change_pending RETURNING id', [connectorId]);
  if (!pending.rowCount) return;
  await gateway.query(
    `INSERT INTO connector_runs (connector_id, status, requested_by) VALUES ($1, 'queued', 'sheet-change') ON CONFLICT DO NOTHING`,
    [connectorId],
  );
}

/**
 * data.<landing_table> (Phase 7, ADR-0014): a clean, queryable copy of each
 * pulled table (all columns, the source's types, no internal columns) for
 * saved queries. Created on the first pull, readable by igw_explorer and
 * igw_query only, replaced in full on every pull inside the caller's
 * transaction. A changed set of columns is refused, like landing.
 */
async function refreshDataTable(g: pg.PoolClient, table: string, t: { columns: { name: string; type: string }[]; rows: (string | null)[][] }) {
  if (!TABLE_NAME.test(table)) throw new RunRefused(`Invalid table name: ${table}`);
  for (const c of t.columns) {
    if (!TABLE_NAME.test(c.name)) throw new RunRefused(`Unsupported column name in ${table}`);
    if (!SAFE_TYPE.test(c.type)) throw new RunRefused(`Unsupported column type in ${table}.${c.name}`);
  }
  const target = `data.${q(table)}`;
  const existing = await g.query<{ name: string; type: string }>(
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a
      WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
    [`data.${table}`],
  );
  if (existing.rows.length === 0) {
    await g.query(`CREATE TABLE ${target} (${t.columns.map((c) => `${q(c.name)} ${c.type}`).join(', ')})`);
    await g.query(`GRANT SELECT ON ${target} TO igw_explorer, igw_query`);
  } else if (JSON.stringify(existing.rows) !== JSON.stringify(t.columns.map((c) => ({ name: c.name, type: c.type })))) {
    throw new RunRefused(`The columns of ${table} changed since the last pull. Saved queries depend on them, so an admin must review before it can be refreshed.`);
  }
  await g.query(`TRUNCATE ${target}`);
  const names = t.columns.map((c) => q(c.name)).join(', ');
  const per = Math.max(1, Math.min(2000, Math.floor(30_000 / Math.max(1, t.columns.length))));
  for (let i = 0; i < t.rows.length; i += per) {
    const params: unknown[] = [];
    const tuples = t.rows.slice(i, i + per).map((r) => `(${r.map((v) => `$${params.push(v)}`).join(', ')})`);
    await g.query(`INSERT INTO ${target} (${names}) VALUES ${tuples.join(', ')}`, params);
  }
}
