import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { COLUMN_NAME, allowedKinds, datasetPublishSchema, datasetUnpublishSchema, kindForSourceType, writeAudit } from '@igw/core';
import { requireRole, sendError } from '../http';
import { pullerWaker } from '../puller-wake';

/**
 * Phase 6b (ADR-0012): publish pulled landing tables as datasets.
 *
 * admin-api never touches the landing database. It reads the catalog the
 * puller keeps (landing_tables), writes a datasets row of kind 'published'
 * with the columns the admin chose, and queues a pull so the puller fills
 * published.rows. Deny by default: no column is exposed unless ticked, no
 * product can read the dataset until an admin grants its scope, and only
 * published (never curated) datasets can be removed.
 */

interface LandingRow {
  landing_table: string;
  product_id: string;
  product_name: string;
  connector_id: string;
  source_table: string;
  row_count: number;
  loaded_at: string;
  columns: { name: string; type: string }[];
  published_as: string[] | null;
}

/** Internal columns of a landing table, and names a dataset may not use. */
const NOT_PUBLISHABLE = (name: string) => name.startsWith('_') || name === 'row_id' || !COLUMN_NAME.test(name);

export function registerPublishRoutes(app: FastifyInstance, deps: { pool: Pool; puller?: { url: string; secret: string } | undefined }) {
  const { pool } = deps;
  const wakePuller = pullerWaker(app, deps.puller);
  const actor = (r: FastifyRequest) => r.session!.username;
  const invalid = (reply: FastifyReply, request: FastifyRequest, fields: Record<string, string>) =>
    reply.code(400).send({ error: { code: 'invalid', message: 'Check the highlighted fields.', request_id: request.id, fields } });

  const landingTables = async (only?: string) => {
    const { rows } = await pool.query<LandingRow>(
      `SELECT l.landing_table, l.product_id, p.name AS product_name, l.connector_id, l.source_table, l.row_count, l.loaded_at, l.columns,
              (SELECT array_agg(d.name ORDER BY d.name) FROM datasets d WHERE d.source_landing_table = l.landing_table) AS published_as
         FROM landing_tables l JOIN products p ON p.id = l.product_id
        WHERE $1::text IS NULL OR l.landing_table = $1
        ORDER BY l.landing_table`,
      [only ?? null],
    );
    return rows.map((r) => ({
      ...r,
      published_as: r.published_as ?? [],
      columns: r.columns.map((c) => {
        const blocked = NOT_PUBLISHABLE(c.name);
        return { ...c, kind: blocked ? null : (kindForSourceType(c.type) ?? null), allowed_kinds: blocked ? [] : allowedKinds(c.type) };
      }),
    }));
  };

  // What has been pulled and could be published. Viewers may look; only admins publish.
  app.get('/api/landing-tables', { preHandler: requireRole('viewer') }, async () =>
    (await landingTables()).map((r) => ({
      landing_table: r.landing_table, product_id: r.product_id, product_name: r.product_name, source_table: r.source_table,
      row_count: r.row_count, loaded_at: r.loaded_at, columns: r.columns, published_as: r.published_as,
    })),
  );

  app.post('/api/datasets', { preHandler: requireRole('admin') }, async (request, reply) => {
    const parsed = datasetPublishSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      const fields: Record<string, string> = {};
      for (const issue of parsed.error.issues) fields[issue.path.join('.') || '_'] ??= issue.message;
      return invalid(reply, request, fields);
    }
    const body = parsed.data;
    const source = (await landingTables(body.landing_table))[0];
    if (!source) return invalid(reply, request, { landing_table: 'Pick a pulled table' });
    const columnKinds: { name: string; kind: string }[] = [];
    for (const name of body.columns) {
      const c = source.columns.find((x) => x.name === name);
      if (!c) return invalid(reply, request, { columns: `${name} is not a column of ${source.landing_table}` });
      if (!c.kind) return invalid(reply, request, { columns: `${name} (${c.type}) cannot be published` });
      const kind = body.kinds?.[name] ?? c.kind;
      if (!c.allowed_kinds.includes(kind)) return invalid(reply, request, { kinds: `${name} (${c.type}) cannot be published as ${kind}` });
      columnKinds.push({ name: c.name, kind });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO datasets (name, source_view, columns, description, kind, source_landing_table, column_kinds, created_by)
         VALUES ($1, 'published.rows', $2, $3, 'published', $4, $5, $6)`,
        [body.name, JSON.stringify(body.columns), body.description, source.landing_table, JSON.stringify(columnKinds), actor(request)],
      );
      // Fill it now rather than at the next scheduled pull (skipped if a run is already pending).
      const run = await client.query<{ id: string }>(
        `INSERT INTO connector_runs (connector_id, status, requested_by) VALUES ($1, 'queued', $2) ON CONFLICT DO NOTHING RETURNING id`,
        [source.connector_id, actor(request)],
      );
      await writeAudit(client, {
        actorType: 'admin', actorId: actor(request), action: 'dataset.publish', targetType: 'dataset', targetId: body.name, ip: request.ip,
        details: { landing_table: source.landing_table, product_id: source.product_id, columns: body.columns, kinds: Object.fromEntries(columnKinds.map((c) => [c.name, c.kind])), ...(run.rows[0] ? { run_id: run.rows[0].id } : {}) },
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if ((err as { code?: string }).code === '23505') return invalid(reply, request, { name: 'A dataset with this name already exists' });
      throw err;
    } finally {
      client.release();
    }
    wakePuller();
    return reply.code(201).send({ name: body.name, scope: `read:dataset.${body.name}`, kind: 'published', source_landing_table: source.landing_table, columns: body.columns });
  });

  // Unpublish: the dataset, its rows (cascade) and every product's grant go together.
  app.post<{ Params: { name: string } }>('/api/datasets/:name/unpublish', { preHandler: requireRole('admin') }, async (request, reply) => {
    const name = request.params.name;
    const parsed = datasetUnpublishSchema.safeParse(request.body ?? {});
    if (!parsed.success || parsed.data.confirm_name !== name) {
      return invalid(reply, request, { confirm_name: 'Type the dataset name to confirm' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // No FOR UPDATE: igw_admin has no UPDATE on datasets. The DELETE below takes the row lock.
      const found = await client.query<{ kind: string }>('SELECT kind FROM datasets WHERE name = $1', [name]);
      const kind = found.rows[0]?.kind;
      if (!kind) {
        await client.query('ROLLBACK');
        return sendError(reply, request, 404, 'not_found', 'Not found.');
      }
      if (kind !== 'published') {
        await client.query('ROLLBACK');
        return sendError(reply, request, 409, 'curated', 'Curated datasets come from reviewed migrations and cannot be removed here.');
      }
      const revoked = await client.query<{ product_id: string }>('DELETE FROM product_scopes WHERE scope = $1 RETURNING product_id', [`read:dataset.${name}`]);
      await client.query('DELETE FROM datasets WHERE name = $1', [name]);
      await writeAudit(client, {
        actorType: 'admin', actorId: actor(request), action: 'dataset.unpublish', targetType: 'dataset', targetId: name, ip: request.ip,
        details: { revoked_from_products: revoked.rows.map((r) => r.product_id) },
      });
      await client.query('COMMIT');
      return { name, revoked_from_products: revoked.rowCount };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  });
}
