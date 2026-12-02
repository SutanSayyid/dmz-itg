import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import type { z } from 'zod';
import {
  EFFECTIVE_STATUS_SQL,
  MAX_LIVE_KEYS,
  generateApiKey,
  keyCreateSchema,
  keyRevokeSchema,
  keyRotateSchema,
  productCreateSchema,
  productUpdateSchema,
  scopesPutSchema,
  writeAudit,
  type KeyEnv,
} from '@igw/core';
import { requireRole, sendError } from '../app';

/**
 * Products, API keys, scopes, datasets, audit and overview (PRD US-02..US-06,
 * US-09, US-11). Every write: admin role (T9), CSRF (checked in app.ts, T4),
 * one transaction that also writes the audit event (T5).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIVE = `k.status IN ('active', 'rotating') AND k.expires_at > now()`;
const KEY_COLUMNS = `k.id, k.prefix, k.label, ${EFFECTIVE_STATUS_SQL} AS status, k.created_by, k.created_at,
  k.expires_at, k.last_used_at, k.revoked_by, k.revoked_at, k.revoke_reason`;
const PRODUCT_COLUMNS = `p.id, p.name, p.owner_email, p.environment, p.description, p.rate_limit_per_min,
  p.created_by, p.created_at, p.disabled_at,
  (SELECT count(*) FROM api_keys k WHERE k.product_id = p.id AND ${LIVE})::int AS live_keys,
  (SELECT count(*) FROM product_scopes s WHERE s.product_id = p.id)::int AS scope_count,
  (SELECT min(k.expires_at) FROM api_keys k WHERE k.product_id = p.id AND ${LIVE}) AS next_expiry,
  (SELECT c.kind FROM connectors c WHERE c.product_id = p.id) AS source_kind,
  (SELECT json_build_object('status', r.status, 'at', r.started_at, 'rows', r.rows_copied)
     FROM connector_runs r JOIN connectors c ON c.id = r.connector_id
    WHERE c.product_id = p.id ORDER BY r.started_at DESC LIMIT 1) AS last_pull`;

type Params = { id: string };
/** A database row passed straight to JSON. */
type Row = Record<string, unknown>;

async function withTx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** A known business refusal raised inside a transaction, answered with a 4xx. */
class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function parse<S extends z.ZodType>(schema: S, body: unknown, request: FastifyRequest, reply: FastifyReply): z.output<S> | undefined {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) fields[issue.path.join('.') || '_'] ??= issue.message;
  void reply.code(400).send({ error: { code: 'invalid', message: 'Check the highlighted fields.', request_id: request.id, fields } });
  return undefined;
}

export function registerGatewayRoutes(app: FastifyInstance, deps: { pool: Pool; pepper: Buffer }) {
  const { pool, pepper } = deps;
  const read = { preHandler: requireRole('viewer') };
  const write = { preHandler: requireRole('admin') };
  const actor = (r: FastifyRequest) => r.session!.username;

  const handleRefusal = (err: unknown, request: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof Refusal) return sendError(reply, request, err.status, err.code, err.message);
    throw err;
  };

  // ---- Datasets (read-only allowlist) -------------------------------------
  app.get('/api/datasets', read, async () => {
    const { rows } = await pool.query<{ name: string; description: string; columns: string[] }>(
      'SELECT name, description, columns, kind, source_landing_table, created_by, created_at FROM datasets ORDER BY name',
    );
    return rows.map((r) => ({ ...r, scope: `read:dataset.${r.name}` }));
  });

  // ---- Products (US-02) ----------------------------------------------------
  app.get('/api/products', read, async () => {
    // Query clients (one per saved query) are managed on the Queries page, not listed as products.
    const { rows } = await pool.query<Row>(`SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.purpose = 'app' ORDER BY p.created_at DESC LIMIT 1000`);
    return rows;
  });

  app.get<{ Params: Params }>('/api/products/:id', read, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const { rows } = await pool.query(`SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.id = $1`, [request.params.id]);
    return rows[0] ?? sendError(reply, request, 404, 'not_found', 'Not found.');
  });

  app.post('/api/products', write, async (request, reply) => {
    const body = parse(productCreateSchema, request.body, request, reply);
    if (!body) return;
    try {
      const product = await withTx(pool, async (c) => {
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO products (name, owner_email, environment, description, created_by)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [body.name, body.owner_email, body.environment, body.description, actor(request)],
        );
        const id = rows[0]!.id;
        await writeAudit(c, {
          actorType: 'admin',
          actorId: actor(request),
          action: 'product.create',
          targetType: 'product',
          targetId: id,
          ip: request.ip,
          details: { product_id: id, name: body.name, environment: body.environment, owner_email: body.owner_email },
        });
        const full = await c.query(`SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.id = $1`, [id]);
        return full.rows[0] as unknown;
      });
      return await reply.code(201).send(product);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        return sendError(reply, request, 409, 'name_taken', 'A product with this name already exists.');
      }
      throw err;
    }
  });

  app.patch<{ Params: Params }>('/api/products/:id', write, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const body = parse(productUpdateSchema, request.body, request, reply);
    if (!body) return;
    try {
      return await withTx(pool, async (c) => {
        const before = await c.query<{ owner_email: string; description: string; rate_limit_per_min: number; disabled: boolean }>(
          `SELECT owner_email, description, rate_limit_per_min, disabled_at IS NOT NULL AS disabled
             FROM products WHERE id = $1 FOR UPDATE`,
          [request.params.id],
        );
        const old = before.rows[0];
        if (!old) throw new Refusal(404, 'not_found', 'Not found.');
        // Fixed column list with COALESCE: no SQL is assembled from input.
        await c.query(
          `UPDATE products SET
             owner_email = COALESCE($2, owner_email),
             description = COALESCE($3, description),
             rate_limit_per_min = COALESCE($4, rate_limit_per_min),
             disabled_at = CASE WHEN $5::boolean IS NULL THEN disabled_at
                                WHEN $5 THEN COALESCE(disabled_at, now()) ELSE NULL END
           WHERE id = $1`,
          [request.params.id, body.owner_email ?? null, body.description ?? null, body.rate_limit_per_min ?? null, body.disabled ?? null],
        );
        const changed = Object.fromEntries(
          (Object.keys(body) as (keyof typeof body)[]).map((k) => [k, { before: old[k], after: body[k] }]),
        );
        await writeAudit(c, {
          actorType: 'admin',
          actorId: actor(request),
          action: 'product.update',
          targetType: 'product',
          targetId: request.params.id,
          ip: request.ip,
          details: { product_id: request.params.id, changed },
        });
        const full = await c.query(`SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.id = $1`, [request.params.id]);
        return full.rows[0] as unknown;
      });
    } catch (err) {
      return handleRefusal(err, request, reply);
    }
  });

  // ---- API keys (US-03, US-05, US-06) -------------------------------------
  app.get<{ Params: Params }>('/api/products/:id/keys', read, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const { rows } = await pool.query<Row>(
      `SELECT ${KEY_COLUMNS} FROM api_keys k WHERE k.product_id = $1 ORDER BY k.created_at DESC`,
      [request.params.id],
    );
    return rows;
  });

  /** Lock the product row so two admins cannot exceed the live-key cap at the same moment. */
  async function lockProduct(c: PoolClient, productId: string) {
    const { rows } = await c.query<{ environment: KeyEnv; disabled: boolean; live: number }>(
      `SELECT p.environment, p.disabled_at IS NOT NULL AS disabled,
              (SELECT count(*) FROM api_keys k WHERE k.product_id = p.id AND ${LIVE})::int AS live
         FROM products p WHERE p.id = $1 FOR UPDATE`,
      [productId],
    );
    const p = rows[0];
    if (!p) throw new Refusal(404, 'not_found', 'Not found.');
    if (p.disabled) throw new Refusal(409, 'product_disabled', 'This product is disabled. Enable it before issuing keys.');
    return p;
  }

  async function insertKey(c: PoolClient, productId: string, env: KeyEnv, label: string, days: number, by: string) {
    const k = generateApiKey(env, pepper);
    const { rows } = await c.query(
      `INSERT INTO api_keys AS k (product_id, key_id, prefix, key_hash, label, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6), $7)
       RETURNING ${KEY_COLUMNS}`,
      [productId, k.keyId, k.prefix, k.hash, label, days, by],
    );
    return { meta: rows[0] as { id: string; prefix: string; expires_at: Date }, key: k.key };
  }

  app.post<{ Params: Params }>('/api/products/:id/keys', write, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const body = parse(keyCreateSchema, request.body, request, reply);
    if (!body) return;
    try {
      const created = await withTx(pool, async (c) => {
        const p = await lockProduct(c, request.params.id);
        if (p.live >= MAX_LIVE_KEYS) {
          throw new Refusal(409, 'key_limit', `A product can have at most ${MAX_LIVE_KEYS} active keys. Revoke one first.`);
        }
        const { meta, key } = await insertKey(c, request.params.id, p.environment, body.label, body.expires_in_days, actor(request));
        await writeAudit(c, {
          actorType: 'admin',
          actorId: actor(request),
          action: 'key.create',
          targetType: 'api_key',
          targetId: meta.id,
          ip: request.ip,
          details: { product_id: request.params.id, prefix: meta.prefix, label: body.label, expires_at: meta.expires_at },
        });
        return { ...meta, key };
      });
      // The only response that ever contains a full key (show once). Cache-Control: no-store is global.
      return await reply.code(201).send(created);
    } catch (err) {
      return handleRefusal(err, request, reply);
    }
  });

  app.post<{ Params: Params }>('/api/keys/:id/rotate', write, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const body = parse(keyRotateSchema, request.body, request, reply);
    if (!body) return;
    try {
      const created = await withTx(pool, async (c) => {
        const old = await c.query<{ product_id: string; prefix: string; label: string; status: string }>(
          `SELECT k.product_id, k.prefix, k.label, ${EFFECTIVE_STATUS_SQL} AS status FROM api_keys k WHERE k.id = $1`,
          [request.params.id],
        );
        const o = old.rows[0];
        if (!o) throw new Refusal(404, 'not_found', 'Not found.');
        const p = await lockProduct(c, o.product_id);
        if (o.status !== 'active') throw new Refusal(409, 'not_rotatable', 'Only an active key can be rotated.');
        if (p.live >= MAX_LIVE_KEYS) {
          throw new Refusal(409, 'key_limit', 'This product already has two active keys. Revoke the other one before rotating.');
        }
        // Old key keeps working for the grace period, never past its own expiry.
        const upd = await c.query<{ expires_at: Date }>(
          `UPDATE api_keys SET status = 'rotating', expires_at = LEAST(expires_at, now() + make_interval(hours => $2))
            WHERE id = $1 RETURNING expires_at`,
          [request.params.id, body.grace_hours],
        );
        const { meta, key } = await insertKey(
          c, o.product_id, p.environment, body.label ?? o.label, body.expires_in_days, actor(request),
        );
        await writeAudit(c, {
          actorType: 'admin',
          actorId: actor(request),
          action: 'key.rotate',
          targetType: 'api_key',
          targetId: request.params.id,
          ip: request.ip,
          details: {
            product_id: o.product_id,
            old_prefix: o.prefix,
            old_key_expires_at: upd.rows[0]!.expires_at,
            new_prefix: meta.prefix,
            new_key_id: meta.id,
            grace_hours: body.grace_hours,
          },
        });
        return { ...meta, key };
      });
      return await reply.code(201).send(created);
    } catch (err) {
      return handleRefusal(err, request, reply);
    }
  });

  app.post<{ Params: Params }>('/api/keys/:id/revoke', write, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const body = parse(keyRevokeSchema, request.body, request, reply);
    if (!body) return;
    try {
      return await withTx(pool, async (c) => {
        const { rows } = await c.query<{ product_id: string; prefix: string; status: string }>(
          `SELECT k.product_id, k.prefix, k.status FROM api_keys k WHERE k.id = $1 FOR UPDATE`,
          [request.params.id],
        );
        const k = rows[0];
        if (!k) throw new Refusal(404, 'not_found', 'Not found.');
        if (k.status === 'revoked') throw new Refusal(409, 'already_revoked', 'This key is already revoked.');
        if (body.confirm_prefix !== k.prefix) {
          throw new Refusal(400, 'prefix_mismatch', 'The prefix you typed does not match this key.');
        }
        const upd = await c.query(
          `UPDATE api_keys AS k SET status = 'revoked', revoked_by = $2, revoked_at = now(), revoke_reason = $3
            WHERE k.id = $1 RETURNING ${KEY_COLUMNS}`,
          [request.params.id, actor(request), body.reason],
        );
        await writeAudit(c, {
          actorType: 'admin',
          actorId: actor(request),
          action: 'key.revoke',
          targetType: 'api_key',
          targetId: request.params.id,
          ip: request.ip,
          details: { product_id: k.product_id, prefix: k.prefix, reason: body.reason },
        });
        return upd.rows[0] as unknown;
      });
    } catch (err) {
      return handleRefusal(err, request, reply);
    }
  });

  // ---- Scopes (US-04) ------------------------------------------------------
  app.get<{ Params: Params }>('/api/products/:id/scopes', read, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const { rows } = await pool.query<{ scope: string; granted_by: string; granted_at: Date }>(
      'SELECT scope, granted_by, granted_at FROM product_scopes WHERE product_id = $1 ORDER BY scope',
      [request.params.id],
    );
    return rows;
  });

  app.put<{ Params: Params }>('/api/products/:id/scopes', write, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const body = parse(scopesPutSchema, request.body, request, reply);
    if (!body) return;
    try {
      return await withTx(pool, async (c) => {
        const p = await c.query('SELECT 1 FROM products WHERE id = $1 FOR UPDATE', [request.params.id]);
        if (!p.rowCount) throw new Refusal(404, 'not_found', 'Not found.');
        const allowed = await c.query<{ scope: string }>(
          `SELECT 'read:dataset.' || name AS scope FROM datasets WHERE 'read:dataset.' || name = ANY($1::text[])`,
          [body.scopes],
        );
        const allowedSet = new Set(allowed.rows.map((r) => r.scope));
        const unknown = body.scopes.filter((s) => !allowedSet.has(s));
        if (unknown.length) throw new Refusal(400, 'unknown_scope', `Not on the dataset allowlist: ${unknown.join(', ')}`);

        const before = await c.query<{ scope: string }>('SELECT scope FROM product_scopes WHERE product_id = $1', [request.params.id]);
        const beforeSet = new Set(before.rows.map((r) => r.scope));
        const added = body.scopes.filter((s) => !beforeSet.has(s));
        const removed = [...beforeSet].filter((s) => !body.scopes.includes(s));
        if (removed.length) {
          await c.query('DELETE FROM product_scopes WHERE product_id = $1 AND scope = ANY($2::text[])', [request.params.id, removed]);
        }
        for (const scope of added) {
          await c.query('INSERT INTO product_scopes (product_id, scope, granted_by) VALUES ($1, $2, $3)', [
            request.params.id, scope, actor(request),
          ]);
        }
        if (added.length || removed.length) {
          await writeAudit(c, {
            actorType: 'admin',
            actorId: actor(request),
            action: 'scope.update',
            targetType: 'product',
            targetId: request.params.id,
            ip: request.ip,
            details: { product_id: request.params.id, added, removed, before: [...beforeSet].sort(), after: [...body.scopes].sort() },
          });
        }
        const { rows } = await c.query(
          'SELECT scope, granted_by, granted_at FROM product_scopes WHERE product_id = $1 ORDER BY scope',
          [request.params.id],
        );
        return rows as unknown;
      });
    } catch (err) {
      return handleRefusal(err, request, reply);
    }
  });

  // ---- Audit and overview (US-09 view, US-11) ------------------------------
  app.get<{ Querystring: { product_id?: string; limit?: string } }>('/api/audit', read, async (request, reply) => {
    const productId = request.query.product_id;
    if (productId !== undefined && !UUID.test(productId)) return sendError(reply, request, 400, 'invalid', 'Invalid product id.');
    const limit = Math.min(Math.max(Number(request.query.limit) || 200, 1), 500);
    const { rows } = await pool.query<Row>(
      // Order by the numeric column (a.id): the selected id is text, and text order puts "999" after "1000".
      `SELECT a.id::text AS id, a.at, a.actor_type, a.actor_id, a.action, a.target_type, a.target_id, host(a.ip) AS ip, a.details
         FROM audit_events a
        WHERE $1::text IS NULL OR a.details->>'product_id' = $1::text
        ORDER BY a.id DESC LIMIT $2`,
      [productId ?? null, limit],
    );
    return rows;
  });

  app.get('/api/overview', read, async () => {
    const [counts, expiring, recent] = await Promise.all([
      pool.query<{ products: number; live_keys: number }>(
        `SELECT (SELECT count(*) FROM products)::int AS products,
                (SELECT count(*) FROM api_keys k WHERE ${LIVE})::int AS live_keys`,
      ),
      pool.query(
        `SELECT p.id AS product_id, p.name AS product_name, k.prefix, k.expires_at
           FROM api_keys k JOIN products p ON p.id = k.product_id
          WHERE ${LIVE} AND k.expires_at < now() + interval '14 days'
          ORDER BY k.expires_at LIMIT 20`,
      ),
      pool.query(
        `SELECT a.id::text AS id, a.at, a.actor_type, a.actor_id, a.action, a.target_type, a.target_id, host(a.ip) AS ip, a.details
           FROM audit_events a ORDER BY a.id DESC LIMIT 8`,
      ),
    ]);
    return { ...counts.rows[0], expiring_soon: expiring.rows, recent: recent.rows };
  });
}
