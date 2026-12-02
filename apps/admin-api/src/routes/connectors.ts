import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { connectorPutSchema, encryptSecret, generateHookToken, safeName, sheetConnectorPutSchema, writeAudit } from '@igw/core';
import { requireRole, sendError } from '../http';
import { pullerWaker } from '../puller-wake';

/**
 * Pull connectors (US-10, T7, T12). The password is write-only: encrypted with
 * AES-256-GCM on the way in and never selected for a response (S21).
 * "Run now" only queues a run; the on-prem puller does the copying (ADR-0005).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Every column except password_encrypted. Keep it that way.
// Never the hook hash either: only its public prefix.
const CONNECTOR_COLUMNS = `id, product_id, kind, host, port, database, username, password_encrypted IS NOT NULL AS password_set,
  tables, spreadsheet_id, sheet_tabs, schedule_minutes, enabled, ssl, updated_at,
  CASE WHEN hook_key_id IS NULL THEN NULL
       ELSE json_build_object('prefix', 'igw_hook_' || hook_key_id, 'created_at', hook_created_at, 'created_by', hook_created_by) END AS hook`;
const RUN_COLUMNS = `id, status, requested_by, started_at, finished_at, rows_copied, tables_copied, error_message`;

type Row = Record<string, unknown>;

export function registerConnectorRoutes(
  app: FastifyInstance,
  deps: {
    pool: Pool;
    encryptionKey: Buffer;
    pepper: Buffer;
    dataApiUrl: string;
    googleServiceAccountEmail: string | null;
    puller?: { url: string; secret: string } | undefined;
  },
) {
  const { pool, encryptionKey, pepper } = deps;

  const wakePuller = pullerWaker(app, deps.puller);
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
    if ((request.body as { kind?: unknown } | undefined)?.kind === 'google_sheet') return saveSheetConnector(request, reply);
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
      // Switching a sheet connector to a database needs a password (it never had one).
      const hadPassword = old ? Boolean((await client.query('SELECT 1 FROM connectors WHERE id = $1 AND password_encrypted IS NOT NULL', [old.id])).rowCount) : false;
      if (!hadPassword && !body.password) {
        await client.query('ROLLBACK');
        return reply.code(400).send({ error: { code: 'invalid', message: 'A password is required for a new connector.', request_id: request.id, fields: { password: 'Required' } } });
      }
      const id = old?.id ?? randomUUID();
      const secret = body.password ? encryptSecret(encryptionKey, body.password, id) : null;
      if (old) {
        await client.query(
          `UPDATE connectors SET kind = 'postgres', host = $2, port = $3, database = $4, username = $5,
             password_encrypted = COALESCE($6, password_encrypted), tables = $7, schedule_minutes = $8,
             enabled = $9, ssl = $10, spreadsheet_id = NULL, sheet_tabs = NULL,
             hook_key_id = NULL, hook_hash = NULL, hook_created_at = NULL, hook_created_by = NULL, updated_at = now()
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

  // ---- Google Sheet connectors (Phase 6c, ADR-0013) ------------------------
  async function saveSheetConnector(request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) {
    const parsed = sheetConnectorPutSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      const fields: Record<string, string> = {};
      for (const i of parsed.error.issues) fields[i.path.join('.') || '_'] ??= i.message;
      return reply.code(400).send({ error: { code: 'invalid', message: 'Check the highlighted fields.', request_id: request.id, fields } });
    }
    const body = parsed.data;
    const tabs = body.tabs.map((tab) => ({ tab, table: safeName(tab, 'sheet') }));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const product = await client.query('SELECT 1 FROM products WHERE id = $1 FOR UPDATE', [request.params.id]);
      if (!product.rowCount) {
        await client.query('ROLLBACK');
        return sendError(reply, request, 404, 'not_found', 'Not found.');
      }
      const existing = await client.query<{ id: string; kind: string; spreadsheet_id: string | null; sheet_tabs: unknown; schedule_minutes: number | null; enabled: boolean }>(
        'SELECT id, kind, spreadsheet_id, sheet_tabs, schedule_minutes, enabled FROM connectors WHERE product_id = $1',
        [request.params.id],
      );
      const old = existing.rows[0];
      const id = old?.id ?? randomUUID();
      if (old) {
        // Switching from a database clears its connection details and stored password.
        await client.query(
          `UPDATE connectors SET kind = 'google_sheet', host = NULL, port = NULL, database = NULL, username = NULL,
             password_encrypted = NULL, ssl = true, spreadsheet_id = $2, sheet_tabs = $3, tables = $4,
             schedule_minutes = $5, enabled = $6, updated_at = now()
           WHERE id = $1`,
          [id, body.spreadsheet, JSON.stringify(tabs), JSON.stringify(tabs.map((t) => t.table)), body.schedule_minutes, body.enabled],
        );
      } else {
        await client.query(
          `INSERT INTO connectors (id, product_id, kind, spreadsheet_id, sheet_tabs, tables, schedule_minutes, enabled, created_by)
           VALUES ($1, $2, 'google_sheet', $3, $4, $5, $6, $7, $8)`,
          [id, request.params.id, body.spreadsheet, JSON.stringify(tabs), JSON.stringify(tabs.map((t) => t.table)), body.schedule_minutes, body.enabled, actor(request)],
        );
      }
      await writeAudit(client, {
        actorType: 'admin', actorId: actor(request), action: old ? 'connector.update' : 'connector.create', targetType: 'connector', targetId: id, ip: request.ip,
        details: {
          product_id: request.params.id,
          before: old ? { ...old, id: undefined } : null,
          after: { kind: 'google_sheet', spreadsheet_id: body.spreadsheet, sheet_tabs: tabs, schedule_minutes: body.schedule_minutes, enabled: body.enabled },
        },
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
  }

  // Not secret: the account sheets must be shared with (Viewer).
  app.get('/api/google/service-account', read, () => ({ email: deps.googleServiceAccountEmail }));

  // Change hook: a new token replaces any old one at once; shown once, stored as an HMAC.
  app.post<{ Params: { id: string } }>('/api/connectors/:id/change-hook', write, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const hook = generateHookToken(pepper);
    const { rows } = await pool.query<{ product_id: string; replaced: boolean }>(
      `UPDATE connectors c SET hook_key_id = $2, hook_hash = $3, hook_created_at = now(), hook_created_by = $4
        FROM connectors old WHERE c.id = $1 AND old.id = c.id AND c.kind = 'google_sheet'
        RETURNING c.product_id, old.hook_key_id IS NOT NULL AS replaced`,
      [request.params.id, hook.keyId, hook.hash, actor(request)],
    );
    const r = rows[0];
    if (!r) return sendError(reply, request, 404, 'not_found', 'Change signals are only for Google Sheet connectors.');
    await writeAudit(pool, {
      actorType: 'admin', actorId: actor(request), action: 'connector.hook_create', targetType: 'connector', targetId: request.params.id, ip: request.ip,
      details: { product_id: r.product_id, prefix: hook.prefix, replaced_previous: r.replaced },
    });
    return reply.code(201).send({
      prefix: hook.prefix,
      token: hook.key,
      url: `${deps.dataApiUrl}/v1/hooks/sheet-change`,
      service_account_email: deps.googleServiceAccountEmail,
    });
  });

  app.post<{ Params: { id: string } }>('/api/connectors/:id/change-hook/revoke', write, async (request, reply) => {
    if (!UUID.test(request.params.id)) return sendError(reply, request, 404, 'not_found', 'Not found.');
    const { rows } = await pool.query<{ product_id: string; prefix: string }>(
      `UPDATE connectors c SET hook_key_id = NULL, hook_hash = NULL, hook_created_at = NULL, hook_created_by = NULL
        FROM connectors old WHERE c.id = $1 AND old.id = c.id AND old.hook_key_id IS NOT NULL
        RETURNING c.product_id, 'igw_hook_' || old.hook_key_id AS prefix`,
      [request.params.id],
    );
    const r = rows[0];
    if (!r) return sendError(reply, request, 404, 'not_found', 'No change signal to revoke.');
    await writeAudit(pool, {
      actorType: 'admin', actorId: actor(request), action: 'connector.hook_revoke', targetType: 'connector', targetId: request.params.id, ip: request.ip,
      details: { product_id: r.product_id, prefix: r.prefix },
    });
    return { revoked: r.prefix };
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
        // A run is already queued: start it now instead of waiting for the next wake-up.
        const queued = await pool.query<Row>(`SELECT ${RUN_COLUMNS} FROM connector_runs WHERE connector_id = $1 AND status = 'queued'`, [request.params.id]);
        if (queued.rows[0]) {
          await writeAudit(pool, {
            actorType: 'admin', actorId: actor(request), action: 'connector.run_started', targetType: 'connector', targetId: request.params.id, ip: request.ip,
            details: { product_id: conn.product_id, run_id: queued.rows[0]['id'] },
          });
          wakePuller();
          return await reply.code(202).send(queued.rows[0]);
        }
        return sendError(reply, request, 409, 'run_pending', 'A run is already running for this connector.');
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
