import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import {
  DATASET_DEFS,
  PARAM_VALUE,
  QUERY_CODE,
  ReadOnlyQueryError,
  SavedQueryError,
  codeFromName,
  compileSavedQuery,
  detectParams,
  queryRunSchema,
  runReadOnlySelect,
  savedQuerySaveSchema,
  writeAudit,
  type QueryParam,
  type QueryTable,
} from '@igw/core';
import { requireRole, sendError } from '../http';

/**
 * Saved queries (Phase 7, ADR-0014), modelled on SAP Business One Service
 * Layer SQLQueries: an admin writes and saves one SELECT with :parameters;
 * each saved query owns a "query client" product whose keys may call only
 * that query (scope read:query.<code>). Keys are issued, rotated and revoked
 * with the existing product key routes. SQL runs on the explorer login
 * (curated.* and data.* only), read-only, with a time limit.
 */

type Body = Record<string, unknown>;
const RUN_LIMIT = 500;

function zodFields(issues: { path: PropertyKey[]; message: string }[]) {
  const fields: Record<string, string> = {};
  for (const i of issues) fields[i.path.map(String).join('.') || '_'] ??= i.message;
  return fields;
}

export function registerQueryRoutes(app: FastifyInstance, deps: { pool: Pool; explorer: Pool | undefined }) {
  const { pool, explorer } = deps;
  const actor = (r: FastifyRequest) => r.session!.username;
  const invalid = (reply: FastifyReply, request: FastifyRequest, fields: Record<string, string>, message = 'Check the highlighted fields.') =>
    reply.code(400).send({ error: { code: 'invalid', message, request_id: request.id, fields } });
  const off = (request: FastifyRequest, reply: FastifyReply) =>
    sendError(reply, request, 503, 'queries_off', 'Queries are not configured on this deployment.');

  /** Compile with declared types and test-run with the sample values. */
  async function tryRun(sql: string, params: { name: string; type: QueryParam['type']; sample: string }[], limit: number) {
    const detected = detectParams(sql);
    const missing = detected.filter((n) => !params.some((p) => p.name === n));
    if (missing.length) throw new SavedQueryError(`Give a type and a sample value for :${missing[0]!}.`);
    const used = params.filter((p) => detected.includes(p.name));
    for (const p of used) if (!PARAM_VALUE[p.type].test(p.sample)) throw new SavedQueryError(`The sample for :${p.name} is not a valid ${p.type}.`);
    const { text } = compileSavedQuery(sql, used);
    const started = Date.now();
    const r = await runReadOnlySelect(explorer!, text, used.map((p) => p.sample), { limit, timeoutMs: 10_000 });
    return { ...r, params: used.map(({ name, type }) => ({ name, type })), ms: Date.now() - started };
  }

  // Tables a query can read: every pulled table (data.*) and the curated datasets.
  app.get('/api/query-tables', { preHandler: requireRole('viewer') }, async (): Promise<QueryTable[]> => {
    const pulled = await pool.query<{
      landing_table: string; source_table: string; columns: { name: string; type: string }[]; row_count: number; loaded_at: string;
      product_name: string; kind: string; sheet_tabs: { tab: string; table: string }[] | null; ready: boolean; connector_id: string;
    }>(
      `SELECT l.landing_table, l.source_table, l.columns, l.row_count, l.loaded_at, p.name AS product_name, c.kind, c.sheet_tabs, c.id AS connector_id,
              EXISTS (SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = 'data' AND t.relname = l.landing_table) AS ready
         FROM landing_tables l JOIN products p ON p.id = l.product_id JOIN connectors c ON c.id = l.connector_id
        WHERE p.disabled_at IS NULL
        ORDER BY p.name, l.source_table`,
    );
    const curated = await pool.query<{ name: string; description: string }>(`SELECT name, description FROM datasets WHERE kind = 'curated' ORDER BY name`);
    return [
      ...pulled.rows.map((r) => ({
        sql_name: `data.${r.landing_table}`,
        label: r.sheet_tabs?.find((t) => t.table === r.source_table)?.tab ?? r.source_table,
        source: `${r.kind === 'google_sheet' ? 'Google Sheet' : 'Database'} · ${r.product_name}`,
        row_count: r.row_count,
        loaded_at: r.loaded_at,
        columns: r.columns,
        ready: r.ready,
        connector_id: r.connector_id,
      })),
      ...curated.rows
        .filter((d) => DATASET_DEFS[d.name])
        .map((d) => ({
          sql_name: DATASET_DEFS[d.name]!.table,
          label: d.description || d.name,
          source: 'Curated',
          row_count: null,
          loaded_at: null,
          columns: DATASET_DEFS[d.name]!.columns.map((c) => ({ name: c.name, type: c.kind })),
          ready: true,
          connector_id: null,
        })),
    ];
  });

  // Try SQL in the editor (admins). Audited like the SQL console.
  app.post('/api/queries/run', { preHandler: requireRole('admin') }, async (request, reply) => {
    if (!explorer) return off(request, reply);
    const parsed = queryRunSchema.safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, request, zodFields(parsed.error.issues));
    let result;
    let failure: string | null = null;
    try {
      result = await tryRun(parsed.data.sql, parsed.data.params, RUN_LIMIT);
    } catch (err) {
      if (!(err instanceof SavedQueryError || err instanceof ReadOnlyQueryError)) throw err;
      failure = err.message;
    }
    await writeAudit(pool, {
      actorType: 'admin', actorId: actor(request), action: 'query.run', ip: request.ip,
      details: { sql: parsed.data.sql.slice(0, 4000), rows: result?.rows.length ?? 0, ...(failure ? { error: failure } : {}) },
    });
    if (!result) return sendError(reply, request, 400, 'query_failed', failure!);
    return { columns: result.columns, rows: result.rows, truncated: result.more, ms: result.ms, params: result.params };
  });

  const LIST = `SELECT q.code, q.name, q.description, q.sql_text, q.params, q.columns, q.product_id, q.created_by, q.created_at, q.updated_by, q.updated_at,
                       p.disabled_at IS NOT NULL AS disabled,
                       (SELECT count(*)::int FROM api_keys k WHERE k.product_id = q.product_id AND k.status <> 'revoked' AND k.expires_at > now()) AS live_keys,
                       (SELECT max(k.last_used_at) FROM api_keys k WHERE k.product_id = q.product_id) AS last_used_at
                  FROM saved_queries q JOIN products p ON p.id = q.product_id`;

  app.get('/api/queries', { preHandler: requireRole('viewer') }, async () => (await pool.query<Record<string, unknown>>(`${LIST} ORDER BY q.updated_at DESC`)).rows);

  app.get<{ Params: { code: string } }>('/api/queries/:code', { preHandler: requireRole('viewer') }, async (request, reply) => {
    if (!QUERY_CODE.test(request.params.code)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const { rows } = await pool.query(`${LIST} WHERE q.code = $1`, [request.params.code]);
    return rows[0] ?? sendError(reply, request, 404, 'not_found', 'Not found.');
  });

  // Save a new query: test-run it, then create its query client and scope, all audited.
  app.post('/api/queries', { preHandler: requireRole('admin') }, async (request, reply) => {
    if (!explorer) return off(request, reply);
    const parsed = savedQuerySaveSchema.safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, request, zodFields(parsed.error.issues));
    const body = parsed.data;
    const code = body.code ?? codeFromName(body.name);
    let tested;
    try {
      tested = await tryRun(body.sql, body.params, 1);
    } catch (err) {
      if (err instanceof SavedQueryError || err instanceof ReadOnlyQueryError) return invalid(reply, request, { sql: err.message }, 'The query did not run.');
      throw err;
    }
    const email = request.session!.email ?? 'unknown@example.invalid';
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const product = await client.query<{ id: string }>(
        `INSERT INTO products (name, owner_email, environment, description, created_by, purpose)
         VALUES ($1, $2, 'dev', $3, $4, 'query') RETURNING id`,
        [`Query: ${code}`, email, `API access for the saved query "${body.name}"`, actor(request)],
      );
      const productId = product.rows[0]!.id;
      await client.query(
        `INSERT INTO saved_queries (code, name, description, sql_text, params, columns, product_id, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
        [code, body.name, body.description, body.sql.trim(), JSON.stringify(tested.params), JSON.stringify(tested.columns), productId, actor(request)],
      );
      await client.query(`INSERT INTO product_scopes (product_id, scope, granted_by) VALUES ($1, $2, $3)`, [productId, `read:query.${code}`, actor(request)]);
      await writeAudit(client, {
        actorType: 'admin', actorId: actor(request), action: 'query.create', targetType: 'query', targetId: code, ip: request.ip,
        details: { product_id: productId, name: body.name, sql: body.sql.slice(0, 4000), params: tested.params },
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if ((err as { code?: string }).code === '23505') return invalid(reply, request, { code: 'A query with this code already exists. Pick another name or code.' });
      throw err;
    } finally {
      client.release();
    }
    const { rows } = await pool.query(`${LIST} WHERE q.code = $1`, [code]);
    return reply.code(201).send(rows[0]);
  });

  // Change a saved query. Its code, keys and URL stay; callers get the new result from the next call.
  app.put<{ Params: { code: string } }>('/api/queries/:code', { preHandler: requireRole('admin') }, async (request, reply) => {
    if (!explorer) return off(request, reply);
    if (!QUERY_CODE.test(request.params.code)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const parsed = savedQuerySaveSchema.safeParse({ ...((request.body) ?? {}), code: request.params.code });
    if (!parsed.success) return invalid(reply, request, zodFields(parsed.error.issues));
    const body = parsed.data;
    let tested;
    try {
      tested = await tryRun(body.sql, body.params, 1);
    } catch (err) {
      if (err instanceof SavedQueryError || err instanceof ReadOnlyQueryError) return invalid(reply, request, { sql: err.message }, 'The query did not run.');
      throw err;
    }
    const before = await pool.query<{ sql_text: string; name: string }>('SELECT sql_text, name FROM saved_queries WHERE code = $1', [request.params.code]);
    if (!before.rows[0]) return sendError(reply, request, 404, 'not_found', 'Not found.');
    await pool.query(
      `UPDATE saved_queries SET name = $2, description = $3, sql_text = $4, params = $5, columns = $6, updated_by = $7, updated_at = now() WHERE code = $1`,
      [request.params.code, body.name, body.description, body.sql.trim(), JSON.stringify(tested.params), JSON.stringify(tested.columns), actor(request)],
    );
    await writeAudit(pool, {
      actorType: 'admin', actorId: actor(request), action: 'query.update', targetType: 'query', targetId: request.params.code, ip: request.ip,
      details: { before: { name: before.rows[0].name, sql: before.rows[0].sql_text.slice(0, 4000) }, after: { name: body.name, sql: body.sql.slice(0, 4000), params: tested.params } },
    });
    return (await pool.query(`${LIST} WHERE q.code = $1`, [request.params.code])).rows[0];
  });

  // Turn a query's API access off or on (its keys stop working at once). Typed code to confirm turning off.
  app.post<{ Params: { code: string } }>('/api/queries/:code/access', { preHandler: requireRole('admin') }, async (request, reply) => {
    if (!QUERY_CODE.test(request.params.code)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const b = (request.body as Body | undefined) ?? {};
    const enabled = b['enabled'] === true;
    if (!enabled && b['confirm_code'] !== request.params.code) return invalid(reply, request, { confirm_code: 'Type the query code to confirm' });
    const { rows } = await pool.query<{ product_id: string }>(
      `UPDATE products p SET disabled_at = CASE WHEN $2 THEN NULL ELSE now() END
         FROM saved_queries q WHERE q.code = $1 AND p.id = q.product_id RETURNING p.id AS product_id`,
      [request.params.code, enabled],
    );
    if (!rows[0]) return sendError(reply, request, 404, 'not_found', 'Not found.');
    await writeAudit(pool, {
      actorType: 'admin', actorId: actor(request), action: enabled ? 'query.enable' : 'query.disable', targetType: 'query', targetId: request.params.code, ip: request.ip,
      details: { product_id: rows[0].product_id },
    });
    return (await pool.query(`${LIST} WHERE q.code = $1`, [request.params.code])).rows[0];
  });
}
