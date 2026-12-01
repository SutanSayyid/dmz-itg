import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import {
  DATASET_DEFS,
  DEFAULT_PAGE_SIZE,
  QueryError,
  buildAggregateQuery,
  buildRowQuery,
  isAggregate,
  parseQuerySpec,
  writeAudit,
} from '@igw/core';
import { requireRole, sendError } from '../http';

/**
 * Explore (Phase 6): let admins and viewers look at the data a product would
 * get BEFORE a key is issued, and copy the exact /v1 URL for a dashboard.
 *
 * Everything here runs on the explorer pool: a login that is a member of
 * igw_explorer only (SELECT on curated.*). Even a hostile raw SQL statement
 * cannot reach keys, sessions, connectors or the audit log, and cannot switch
 * to a stronger role, because this login has none to switch to.
 */

const MAX_SQL_LENGTH = 10_000;
const MAX_SQL_ROWS = 1000;
const STARTS_AS_READ = /^\s*(select|with)\b/i;

type Params = Record<string, string>;

export function registerExploreRoutes(app: FastifyInstance, deps: { pool: Pool; explorer: Pool | undefined }) {
  const { pool, explorer } = deps;
  const actor = (r: FastifyRequest) => r.session!.username;
  const off = (request: FastifyRequest, reply: FastifyReply) =>
    sendError(reply, request, 503, 'explore_off', 'Explore is not configured on this deployment.');

  app.get('/api/explore/datasets', { preHandler: requireRole('viewer') }, async () => {
    const { rows } = await pool.query<{ name: string; description: string }>('SELECT name, description FROM datasets ORDER BY name');
    return rows
      .filter((d) => DATASET_DEFS[d.name])
      .map((d) => ({ ...d, columns: DATASET_DEFS[d.name]!.columns.map((c) => ({ name: c.name, type: c.kind })) }));
  });

  // Structured query: exactly the /v1 parameters, so the preview IS what a key would get.
  app.post<{ Body: { dataset?: unknown; params?: unknown } }>('/api/explore/query', { preHandler: requireRole('viewer') }, async (request, reply) => {
    if (!explorer) return off(request, reply);
    const name = typeof request.body?.dataset === 'string' ? request.body.dataset : '';
    const def = DATASET_DEFS[name];
    const listed = def ? (await pool.query('SELECT 1 FROM datasets WHERE name = $1', [name])).rowCount : 0;
    if (!def || !listed) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const raw = request.body?.params;
    if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) {
      return sendError(reply, request, 400, 'bad_request', 'params must be an object of strings.');
    }
    const params: Params = {};
    for (const [k, v] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
      if (typeof v !== 'string' || k.length > 80) return sendError(reply, request, 400, 'bad_request', 'params must be an object of strings.');
      params[k] = v;
    }
    try {
      const { spec, used } = parseQuerySpec(def, params);
      const unknown = Object.keys(params).filter((k) => !used.has(k));
      if (unknown.length) return sendError(reply, request, 400, 'bad_request', `Unknown parameter: ${unknown[0]!.slice(0, 40)}`);
      if (!isAggregate(spec) && params['limit'] !== undefined) {
        return sendError(reply, request, 400, 'bad_request', 'limit needs group_by, a metric or count=1.');
      }
      const q = isAggregate(spec) ? buildAggregateQuery(def, spec) : buildRowQuery(def, spec, '0', DEFAULT_PAGE_SIZE + 1);
      const { rows } = await explorer.query<Record<string, unknown>>(q.text, q.params);
      const out = rows.slice(0, isAggregate(spec) ? rows.length : DEFAULT_PAGE_SIZE).map((r) => Object.fromEntries(q.columns.map((c) => [c, r[c]])));
      await writeAudit(pool, {
        actorType: 'admin', actorId: actor(request), action: 'explore.query', targetType: 'dataset', targetId: name, ip: request.ip,
        details: { params, rows: out.length },
      });
      const search = new URLSearchParams(params).toString();
      return { dataset: name, mode: isAggregate(spec) ? 'aggregate' : 'rows', columns: q.columns, rows: out, api_path: `/v1/datasets/${name}${search ? `?${search}` : ''}` };
    } catch (err) {
      if (err instanceof QueryError) return sendError(reply, request, 400, 'bad_request', err.message);
      throw err;
    }
  });

  // Raw SQL: admins only, one read-only statement, timeout, row cap, always rolled back, always audited.
  app.post<{ Body: { sql?: unknown } }>('/api/explore/sql', { preHandler: requireRole('admin') }, async (request, reply) => {
    if (!explorer) return off(request, reply);
    const sql = typeof request.body?.sql === 'string' ? request.body.sql.trim().replace(/;\s*$/, '') : '';
    if (!sql || sql.length > MAX_SQL_LENGTH) return sendError(reply, request, 400, 'bad_request', `Enter one SELECT statement (up to ${MAX_SQL_LENGTH} characters).`);
    if (!STARTS_AS_READ.test(sql)) {
      // Refused before it reaches the database, but the attempt is still on the record.
      await writeAudit(pool, {
        actorType: 'admin', actorId: actor(request), action: 'explore.sql', ip: request.ip,
        details: { sql: sql.slice(0, 4000), rows: 0, error: 'refused: not a SELECT statement' },
      });
      return sendError(reply, request, 400, 'bad_request', 'Only SELECT (or WITH ... SELECT) statements can run here.');
    }

    const started = Date.now();
    const client = await explorer.connect();
    let result: { columns: string[]; rows: Record<string, unknown>[]; truncated: boolean } | null = null;
    let failure: string | null = null;
    try {
      await client.query('BEGIN TRANSACTION READ ONLY');
      await client.query("SET LOCAL statement_timeout = '5s'");
      // Extended protocol (a values array, even empty) refuses more than one statement.
      const r = await client.query<Record<string, unknown>>({ text: `SELECT * FROM (${sql}) AS explore_q LIMIT ${MAX_SQL_ROWS + 1}`, values: [] });
      result = { columns: r.fields.map((f) => f.name), rows: r.rows.slice(0, MAX_SQL_ROWS), truncated: r.rows.length > MAX_SQL_ROWS };
    } catch (err) {
      failure = err instanceof Error ? err.message.slice(0, 300) : 'Query failed';
    } finally {
      // Roll back, then destroy the connection instead of returning it to the pool, so nothing
      // the statement did to the session (e.g. set_config(..., false)) can reach a later query.
      await client.query('ROLLBACK').catch(() => undefined);
      client.release(true);
    }
    await writeAudit(pool, {
      actorType: 'admin', actorId: actor(request), action: 'explore.sql', ip: request.ip,
      details: { sql: sql.slice(0, 4000), rows: result?.rows.length ?? 0, ms: Date.now() - started, ...(failure ? { error: failure } : {}) },
    });
    if (!result) return sendError(reply, request, 400, 'query_failed', failure ?? 'Query failed');
    return { ...result, ms: Date.now() - started };
  });
}
