import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { waitUntil } from '@vercel/functions';
import { connectorPutSchema, encryptSecret, writeAudit } from '@igw/core';
import { requireRole, sendError } from '../http';

/**
 * Pull connectors (US-10, T7, T12). The password is write-only: encrypted with
 * AES-256-GCM on the way in and never selected for a response (S21).
 * "Run now" only queues a run; the on-prem puller does the copying (ADR-0005).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Every column except password_encrypted. Keep it that way.
const CONNECTOR_COLUMNS = `id, product_id, host, port, database, username, true AS password_set,
  tables, schedule_minutes, enabled, ssl, updated_at`;
const RUN_COLUMNS = `id, status, requested_by, started_at, finished_at, rows_copied, tables_copied, error_message`;

type Row = Record<string, unknown>;

export function registerConnectorRoutes(
  app: FastifyInstance,
  deps: { pool: Pool; encryptionKey: Buffer; puller?: { url: string; secret: string } | undefined },
) {
  const { pool, encryptionKey } = deps;

  /**
   * Cloud only: wake the internal puller service through its Vercel binding.
   * Locally/on-prem the polling worker picks the run up instead.
   */
  const wakePuller = () => {
    if (!deps.puller) return;
    const call = fetch(new URL('internal/drain', deps.puller.url), {
      method: 'POST',
      headers: { 'x-igw-trigger': deps.puller.secret },
    }).then(() => undefined, (err: unknown) => app.log.warn({ reason: err instanceof Error ? err.message : 'unknown' }, 'puller trigger failed'));
    waitUntil(call);
  };
  const read = { preHandler: requireRole('viewer') };
  const write = { preHandler: requireRole('admin') };
  const actor = (r: FastifyRequest) => r.session!.username;

  app.get<{ Params: { id: string } }>('/api/products/:id/connector', read, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const { rows } = await pool.query<Row>(`SELECT ${CONNECTOR_COLUMNS} FROM connectors WHERE product_id = $1`, [request.params.id]);
    return rows[0] ?? null;
  });

  app.put<{ Params: { id: string } }>('/api/products/:id/connector', write, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const parsed = connectorPutSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      const fields: Record<string, string> = {};
      for (const i of parsed.error.issues) fields[i.path.join('.') || '_'] ??= i.message;
      return reply.code(400).send({ error: { code: 'invalid', message: 'Check the highlighted fields.', request_id: request.id, fields } });
    }
    const body = parsed.data;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const product = await client.query('SELECT 1 FROM products WHERE id = $1 FOR UPDATE', [request.params.id]);
      if (!product.rowCount) {
        await client.query('ROLLBACK');
        return sendError(reply, request, 404, 'not_found', 'Not found.');
      }
      const existing = await client.query<{ id: string; host: string; port: number; database: string; username: string; tables: string[]; schedule_minutes: number | null; enabled: boolean; ssl: boolean }>(
        'SELECT id, host, port, database, username, tables, schedule_minutes, enabled, ssl FROM connectors WHERE product_id = $1',
        [request.params.id],
      );
      const old = existing.rows[0];
      if (!old && !body.password) {
        await client.query('ROLLBACK');
        return reply.code(400).send({ error: { code: 'invalid', message: 'A password is required for a new connector.', request_id: request.id, fields: { password: 'Required' } } });
      }
      const id = old?.id ?? randomUUID();
      const secret = body.password ? encryptSecret(encryptionKey, body.password, id) : null;
      if (old) {
        await client.query(
          `UPDATE connectors SET host = $2, port = $3, database = $4, username = $5,
             password_encrypted = COALESCE($6, password_encrypted), tables = $7, schedule_minutes = $8,
             enabled = $9, ssl = $10, updated_at = now()
           WHERE id = $1`,
          [id, body.host, body.port, body.database, body.username, secret, JSON.stringify(body.tables), body.schedule_minutes, body.enabled, body.ssl],
        );
      } else {
        await client.query(
          `INSERT INTO connectors (id, product_id, host, port, database, username, password_encrypted, tables, schedule_minutes, enabled, ssl, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [id, request.params.id, body.host, body.port, body.database, body.username, secret, JSON.stringify(body.tables), body.schedule_minutes, body.enabled, body.ssl, actor(request)],
        );
      }
      const after = { host: body.host, port: body.port, database: body.database, username: body.username, tables: body.tables, schedule_minutes: body.schedule_minutes, enabled: body.enabled, ssl: body.ssl };
      await writeAudit(client, {
        actorType: 'admin',
        actorId: actor(request),
        action: old ? 'connector.update' : 'connector.create',
        targetType: 'connector',
        targetId: id,
        ip: request.ip,
        // Never the password: only whether it changed.
        details: { product_id: request.params.id, before: old ? { ...old, id: undefined } : null, after, password_changed: Boolean(body.password) },
      });
      const { rows } = await client.query<Row>(`SELECT ${CONNECTOR_COLUMNS} FROM connectors WHERE id = $1`, [id]);
      await client.query('COMMIT');
      return rows[0];
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  });

  app.post<{ Params: { id: string } }>('/api/connectors/:id/run', write, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const c = await pool.query<{ product_id: string }>('SELECT product_id FROM connectors WHERE id = $1', [request.params.id]);
    const conn = c.rows[0];
    if (!conn) return sendError(reply, request, 404, 'not_found', 'Not found.');
    try {
      const { rows } = await pool.query<Row & { id: string }>(
        `INSERT INTO connector_runs (connector_id, status, requested_by) VALUES ($1, 'queued', $2) RETURNING ${RUN_COLUMNS}`,
        [request.params.id, actor(request)],
      );
      await writeAudit(pool, {
        actorType: 'admin',
        actorId: actor(request),
        action: 'connector.run_requested',
        targetType: 'connector',
        targetId: request.params.id,
        ip: request.ip,
        details: { product_id: conn.product_id, run_id: rows[0]!.id },
      });
      wakePuller();
      return await reply.code(202).send(rows[0]);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        return sendError(reply, request, 409, 'run_pending', 'A run is already queued or running for this connector.');
      }
      throw err;
    }
  });

  app.get<{ Params: { id: string } }>('/api/connectors/:id/runs', read, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const { rows } = await pool.query<Row>(
      `SELECT ${RUN_COLUMNS} FROM connector_runs WHERE connector_id = $1 ORDER BY started_at DESC LIMIT 20`,
      [request.params.id],
    );
    return rows;
  });
}
