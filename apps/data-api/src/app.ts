import { randomUUID } from 'node:crypto';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { waitUntil } from '@vercel/functions';
import {
  listDatasetDefs,
  loadDatasetDef,
  DATASET_NAME,
  DEFAULT_PAGE_SIZE,
  QueryError,
  buildAggregateQuery,
  buildRowQuery,
  isAggregate,
  parseQuerySpec,
  HOOK_PATTERN,
  KEY_PATTERN,
  QUERY_CODE,
  ReadOnlyQueryError,
  SavedQueryError,
  compileSavedQuery,
  paramValues,
  runReadOnlySelect,
  type QueryParam,
  hashApiKey,
  MAX_AGGREGATE_ROWS,
  MAX_PAGE_SIZE,
  decodeCursor,
  encodeCursor,
  verifyApiKey,
  writeAudit,
  type VerifiedKey,
} from '@igw/core';
import type { DataConfig } from './config';

/**
 * The DMZ-facing read API (DESIGN 5, ADR-0002). Separate app, separate DB
 * role (igw_data), no cookies, no CORS, no admin routes (S26).
 *
 * Order of checks for /v1/datasets*: key (401) -> rate limit (429) ->
 * dataset exists (404) -> scope (403) -> input (400) -> data.
 */

declare module 'fastify' {
  interface FastifyRequest {
    apiKey: VerifiedKey | null;
    auditDataset: string | null;
    auditRows: number;
  }
}

export interface DataAppDeps {
  config: DataConfig;
  pool: Pool;
  /** Saved queries (ADR-0014): a login that is a member of igw_query only. */
  queryPool?: Pool;
  logStream?: NodeJS.WritableStream;
  /** Tests only (S20). Never used by server.ts. */
  extraRoutes?: (app: FastifyInstance) => void;
}

const UNAUTHORIZED = 'Missing or invalid API key.';

function sendError(reply: FastifyReply, request: FastifyRequest, status: number, code: string, message: string) {
  return reply.code(status).send({ error: { code, message, request_id: request.id } });
}

/** Bearer token from Authorization, or null. Only the Authorization header is accepted. */
function presentedKey(request: FastifyRequest): string | null {
  const h = request.headers.authorization;
  if (typeof h !== 'string') return null;
  const m = /^Bearer ([^\s]{1,200})$/.exec(h);
  return m ? m[1]! : null;
}

/** Safe to log: the public prefix of a well-formed key, never the secret. */
function prefixOf(key: string | null): string | null {
  const m = key ? KEY_PATTERN.exec(key) : null;
  return m ? `igw_${m[1]}_${m[2]}` : null;
}

export async function buildDataApp(deps: DataAppDeps): Promise<FastifyInstance> {
  const { config, pool } = deps;
  /** Cloud only: start the queued pull now through the Vercel binding; on-prem the worker polls. */
  const wakePuller = () => {
    if (!config.puller) return;
    const call = fetch(new URL('internal/drain', config.puller.url), { method: 'POST', headers: { 'x-igw-trigger': config.puller.secret } })
      .then(() => undefined, (err: unknown) => app.log.warn({ reason: err instanceof Error ? err.message : 'unknown' }, 'puller trigger failed'));
    waitUntil(call);
  };

  const app = Fastify({
    logger: {
      level: 'info',
      ...(deps.logStream ? { stream: deps.logStream } : {}),
      redact: {
        paths: ['req.headers.authorization', 'req.headers["x-api-key"]', 'req.headers.cookie'],
        censor: '[redacted]',
      },
      serializers: {
        req: (req: FastifyRequest) => ({ id: req.id, method: req.method, url: req.url }),
      },
    },
    genReqId: () => randomUUID(),
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
    connectionTimeout: 10_000,
    requestTimeout: 10_000,
  });

  app.decorateRequest('apiKey', null);
  app.decorateRequest('auditDataset', null);
  app.decorateRequest('auditRows', 0);

  await app.register(helmet, {
    contentSecurityPolicy: { useDefaults: false, directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' },
  });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  app.setErrorHandler((err: { statusCode?: number }, request, reply) => {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) request.log.error({ err }, 'unhandled error');
    return sendError(reply, request, status, status === 500 ? 'internal' : 'bad_request', status === 500 ? 'Something went wrong.' : 'The request was not valid.');
  });
  app.setNotFoundHandler((request, reply) => sendError(reply, request, 404, 'not_found', 'Not found.'));

  // Audit every data API call after the response (US-09): prefix, product, endpoint, dataset, status, rows, latency, IP.
  app.addHook('onResponse', async (request, reply) => {
    const isQuery = request.url.startsWith('/v1/queries');
    if (!request.url.startsWith('/v1/datasets') && !isQuery) return; // sheet change signals audit themselves
    try {
      await writeAudit(pool, {
        actorType: 'key',
        actorId: request.apiKey?.prefix ?? prefixOf(presentedKey(request)) ?? 'anonymous',
        action: 'api.request',
        ...(request.auditDataset ? { targetType: isQuery ? 'query' : 'dataset', targetId: request.auditDataset } : {}),
        ip: request.ip,
        details: {
          ...(request.apiKey ? { product_id: request.apiKey.productId } : {}),
          method: request.method,
          endpoint: request.routeOptions.url ?? 'unknown',
          status: reply.statusCode,
          rows: request.auditRows,
          latency_ms: Math.round(reply.elapsedTime),
        },
      });
    } catch (err) {
      request.log.error({ err }, 'audit write failed');
    }
  });

  /** Key check + per-key rate limit, for every /v1/datasets* route. */
  async function authenticate(request: FastifyRequest, reply: FastifyReply) {
    const verified = await verifyApiKey(pool, config.pepper, presentedKey(request));
    if (!verified) {
      reply.header('WWW-Authenticate', 'Bearer');
      return sendError(reply, request, 401, 'unauthorized', UNAUTHORIZED);
    }
    request.apiKey = verified;

    const { rows } = await pool.query<{ count: number; limit: number; retry_after: number }>(
      `WITH w AS (
         INSERT INTO rate_limit_windows (api_key_id, window_start, count)
         VALUES ($1, date_trunc('minute', now()), 1)
         ON CONFLICT (api_key_id, window_start) DO UPDATE SET count = rate_limit_windows.count + 1
         RETURNING count
       )
       SELECT w.count, p.rate_limit_per_min AS limit,
              ceil(extract(epoch FROM date_trunc('minute', now()) + interval '1 minute' - now()))::int AS retry_after
         FROM w, products p WHERE p.id = $2`,
      [verified.apiKeyId, verified.productId],
    );
    const r = rows[0]!;
    if (r.count > r.limit) {
      reply.header('Retry-After', String(Math.max(1, r.retry_after)));
      return sendError(reply, request, 429, 'rate_limited', 'Too many requests for this key. Retry after the time in Retry-After.');
    }
    // Throttled bookkeeping: at most one write per key per minute.
    await pool.query(
      `UPDATE api_keys SET last_used_at = now()
        WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '60 seconds')`,
      [verified.apiKeyId],
    );
    if (r.count === 1) {
      await pool.query(`DELETE FROM rate_limit_windows WHERE api_key_id = $1 AND window_start < now() - interval '5 minutes'`, [verified.apiKeyId]);
    }
  }

  /** Datasets this product may read: scoped AND in the DB allowlist AND known to this code. */
  async function readable(productScopes: string[]): Promise<{ name: string; description: string; columns: { name: string; type: string }[] }[]> {
    const all = await listDatasetDefs(pool);
    return all
      .filter((d) => productScopes.includes(`read:dataset.${d.name}`))
      .map((d) => ({ name: d.name, description: d.description, columns: d.def.columns.map((c) => ({ name: c.name, type: c.kind })) }));
  }

  /**
   * Sheet change signal (Phase 6c, ADR-0013). The sheet's Apps Script sends
   * its hook token on each edit; nothing else is accepted (no body is read).
   * The token's HMAC goes to connector_change_ping(), the only connector
   * access this role has: it queues ONE pull and never returns data. Any
   * token problem is the same 401, like API keys.
   */
  app.post('/v1/hooks/sheet-change', async (request, reply) => {
    const token = presentedKey(request);
    const m = token ? HOOK_PATTERN.exec(token) : null;
    const prefix = m ? `igw_hook_${m[1]}` : 'anonymous';
    let result = 'denied';
    let ids: { connector_id: string | null; product_id: string | null } = { connector_id: null, product_id: null };
    if (m) {
      const { rows } = await pool.query<{ result: string; connector_id: string | null; product_id: string | null }>(
        'SELECT result, connector_id, product_id FROM connector_change_ping($1, $2)',
        [m[1], hashApiKey(config.pepper, token!)],
      );
      result = rows[0]?.result ?? 'denied';
      ids = rows[0] ?? ids;
    }
    await writeAudit(pool, {
      actorType: 'key', actorId: prefix, action: 'connector.change_signal', ip: request.ip,
      ...(ids.connector_id ? { targetType: 'connector', targetId: ids.connector_id } : {}),
      details: { result, ...(ids.product_id ? { product_id: ids.product_id } : {}) },
    });
    if (result === 'denied') return sendError(reply, request, 401, 'unauthorized', 'Missing or invalid hook token.');
    // Coalesced too: the queued or follow-up pull must be picked up even if nothing else wakes the puller.
    wakePuller();
    return reply.code(202).send({ status: result });
  });

  app.get('/v1/health', (_request, reply) => reply.send({ status: 'ok' }));

  /**
   * Saved query (Phase 7, ADR-0014), like SAP Service Layer SQLQueries('code')/List.
   * Order of checks: key (401) -> rate limit (429) -> query exists (404) ->
   * scope read:query.<code> (403) -> parameters (400) -> run.
   * The caller sends parameter VALUES only; they are bind parameters with a
   * fixed cast. The SQL itself was written and saved by an admin.
   */
  app.get<{ Params: { code: string }; Querystring: Record<string, string | undefined> }>(
    '/v1/queries/:code',
    { preHandler: authenticate },
    async (request, reply) => {
      const code = request.params.code;
      const saved = QUERY_CODE.test(code)
        ? (await pool.query<{ sql_text: string; params: QueryParam[] }>('SELECT sql_text, params FROM saved_queries WHERE code = $1', [code])).rows[0]
        : undefined;
      if (!saved) return sendError(reply, request, 404, 'not_found', 'Not found.');
      request.auditDataset = code;
      if (!request.apiKey!.scopes.includes(`read:query.${code}`)) {
        return sendError(reply, request, 403, 'forbidden', 'This key is not allowed to run this query.');
      }
      if (!deps.queryPool) return sendError(reply, request, 503, 'queries_off', 'Saved queries are not available on this deployment.');

      const q = request.query;
      const known = new Set(['$top', '$skip', ...saved.params.map((p) => p.name)]);
      const unknown = Object.keys(q).filter((k) => !known.has(k));
      if (unknown.length) return sendError(reply, request, 400, 'bad_request', `Unknown parameter: ${unknown[0]!.slice(0, 40)}`);
      const top = q['$top'] ?? '100';
      const skip = q['$skip'] ?? '0';
      if (!/^\d{1,4}$/.test(top) || Number(top) < 1 || Number(top) > 1000) return sendError(reply, request, 400, 'bad_request', '$top must be 1 to 1000.');
      if (!/^\d{1,7}$/.test(skip)) return sendError(reply, request, 400, 'bad_request', '$skip must be 0 or more.');

      let compiled;
      let values;
      try {
        values = paramValues(saved.params, q);
        compiled = compileSavedQuery(saved.sql_text, saved.params);
      } catch (err) {
        if (err instanceof SavedQueryError) return sendError(reply, request, 400, 'bad_request', err.message);
        throw err;
      }
      let result;
      try {
        result = await runReadOnlySelect(deps.queryPool, compiled.text, values, { limit: Number(top), offset: Number(skip), timeoutMs: 10_000 });
      } catch (err) {
        if (!(err instanceof ReadOnlyQueryError)) throw err;
        // The reason goes to the log for the admin; the caller gets no SQL details.
        request.log.warn({ query: code, reason: err.message }, 'saved query failed');
        return sendError(reply, request, 502, 'query_failed', 'The saved query could not run. Ask the gateway admin to check it.');
      }
      request.auditRows = result.rows.length;
      const next = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => e[1] !== undefined));
      next.set('$top', top);
      next.set('$skip', String(Number(skip) + result.rows.length));
      return {
        query: code,
        columns: result.columns,
        rows: result.rows,
        next: result.more ? `/v1/queries/${code}?${next.toString()}` : null,
      };
    },
  );

  app.get('/v1/datasets', { preHandler: authenticate }, async (request) => {
    const list = await readable(request.apiKey!.scopes);
    request.auditRows = list.length;
    return { datasets: list };
  });

  app.get<{ Params: { name: string }; Querystring: Record<string, string | undefined> }>(
    '/v1/datasets/:name',
    { preHandler: authenticate },
    async (request, reply) => {
      const name = request.params.name;
      // Allowlisted (datasets table) and defined: curated in code, or published by an admin.
      const def = DATASET_NAME.test(name) ? await loadDatasetDef(pool, name) : undefined;
      if (!def) return sendError(reply, request, 404, 'not_found', 'Not found.');
      request.auditDataset = name;
      if (!request.apiKey!.scopes.includes(`read:dataset.${name}`)) {
        return sendError(reply, request, 403, 'forbidden', 'This key is not allowed to read this dataset.');
      }

      // Structured query (Phase 6): only names from the dataset definition, values as parameters.
      let parsed;
      try {
        parsed = parseQuerySpec(def, request.query);
      } catch (err) {
        if (err instanceof QueryError) return sendError(reply, request, 400, 'bad_request', err.message);
        throw err;
      }
      const { spec, used } = parsed;
      const { page_size, cursor } = request.query;
      const unknown = Object.keys(request.query).filter((k) => !used.has(k) && k !== 'page_size' && k !== 'cursor');
      if (unknown.length > 0) return sendError(reply, request, 400, 'bad_request', 'Unknown query parameter.');

      if (isAggregate(spec)) {
        if (page_size !== undefined || cursor !== undefined) {
          return sendError(reply, request, 400, 'bad_request', 'Use limit (not page_size or cursor) with group_by, sum, avg, min, max or count.');
        }
        let q;
        try {
          q = buildAggregateQuery(def, spec);
        } catch (err) {
          if (err instanceof QueryError) return sendError(reply, request, 400, 'bad_request', err.message);
          throw err;
        }
        const { rows } = await pool.query<Record<string, unknown>>(q.text, q.params);
        request.auditRows = rows.length;
        return { dataset: name, mode: 'aggregate', columns: q.columns, rows };
      }

      if (spec.orderBy || spec.limit !== MAX_AGGREGATE_ROWS) {
        return sendError(reply, request, 400, 'bad_request', 'order_by and limit apply to aggregate queries; use page_size and cursor for rows.');
      }
      let size = DEFAULT_PAGE_SIZE;
      if (page_size !== undefined) {
        if (!/^[0-9]{1,6}$/.test(page_size) || Number(page_size) < 1 || Number(page_size) > MAX_PAGE_SIZE) {
          return sendError(reply, request, 400, 'bad_request', `page_size must be a whole number from 1 to ${MAX_PAGE_SIZE}.`);
        }
        size = Number(page_size);
      }
      let after = 0n;
      if (cursor !== undefined) {
        const decoded = decodeCursor(cursor);
        if (decoded === null) return sendError(reply, request, 400, 'bad_request', 'Invalid cursor.');
        after = decoded;
      }

      const q = buildRowQuery(def, spec, after.toString(), size + 1);
      const { rows } = await pool.query<Record<string, unknown> & { row_id: string }>(q.text, q.params);
      const page = rows.slice(0, size);
      const last = page.at(-1);
      request.auditRows = page.length;
      return {
        dataset: name,
        mode: 'rows',
        columns: q.columns,
        // Only defined columns leave the API (S9); row_id stays internal.
        rows: page.map((r) => Object.fromEntries(q.columns.map((c) => [c, r[c]]))),
        next_cursor: rows.length > size && last ? encodeCursor(last.row_id) : null,
      };
    },
  );

  deps.extraRoutes?.(app);
  return app;
}
