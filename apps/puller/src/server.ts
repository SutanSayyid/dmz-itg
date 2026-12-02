/**
 * The puller as an INTERNAL Vercel service (cloud test env, ADR-0007).
 * There is no public rewrite to it: only admin-api reaches it, through a
 * Vercel service binding (PULLER_URL), when an admin clicks Run now.
 * Bindings are not authenticated by Vercel, so the trigger also carries a
 * shared secret (PULLER_TRIGGER_SECRET), compared in constant time.
 * Locally and on-prem, use the polling worker (worker.ts) instead.
 */
import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import pg from 'pg';
import { z } from 'zod';
import { databaseUrl, parseEncryptionKey, pgConfig, withCredentials } from '@igw/core';
import { createSheetsReader } from './google';
import { claimNextRun, executeRun, type PullerDeps } from './run';

const onVercel = Boolean(process.env['VERCEL']);
const envFile = path.resolve(import.meta.dirname, '../../../.env');
if (!onVercel && existsSync(envFile)) process.loadEnvFile(envFile);

const env = z
  .object({
    PULLER_DB_PASSWORD: z.string().min(24),
    CONNECTOR_ENCRYPTION_KEY: z.string().min(1),
    GOOGLE_SERVICE_ACCOUNT_JSON: z.string().min(2).optional(),
    PULLER_TRIGGER_SECRET: z.string().min(32),
    PULLER_PORT: z.coerce.number().int().default(8002),
  })
  .parse(process.env);

const deps: PullerDeps = {
  gateway: new pg.Pool({ ...pgConfig(withCredentials(databaseUrl('gateway', 'pooled'), 'igw_puller_app', env.PULLER_DB_PASSWORD)), max: 2 }),
  landing: new pg.Pool({ ...pgConfig(databaseUrl('landing', 'direct')), max: 2 }),
  encryptionKey: parseEncryptionKey(env.CONNECTOR_ENCRYPTION_KEY),
  // Google Sheet connectors (ADR-0013): read-only service account, only if configured.
  ...(env.GOOGLE_SERVICE_ACCOUNT_JSON ? { sheets: createSheetsReader(env.GOOGLE_SERVICE_ACCOUNT_JSON) } : {}),
};

const secret = Buffer.from(env.PULLER_TRIGGER_SECRET);
const app = Fastify({ logger: { level: 'info', redact: ['req.headers["x-igw-trigger"]'] }, bodyLimit: 1024 });

app.post('/internal/drain', async (request, reply) => {
  const given = Buffer.from(String(request.headers['x-igw-trigger'] ?? ''));
  if (given.length !== secret.length || !timingSafeEqual(given, secret)) {
    return reply.code(404).send({ error: { code: 'not_found', message: 'Not found.' } });
  }
  // Process what is queued, including follow-up pulls queued by sheet edits during a run.
  // A new run only starts in the first 2 minutes of this call, so it can finish well
  // inside the function's time limit; anything left waits for the next wake-up.
  const started = Date.now();
  let processed = 0;
  for (let c = await claimNextRun(deps.gateway); c; c = Date.now() - started < 120_000 ? await claimNextRun(deps.gateway) : null) {
    await executeRun(deps, c.runId, c.connectorId);
    processed++;
  }
  return { processed };
});
app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: 'not_found', message: 'Not found.' } }));

if (onVercel) {
  // Do NOT await: Vercel's runtime captures the server from listen() and the
  // promise never settles there, so awaiting it blocks module start-up forever.
  app.listen({ port: Number(process.env['PORT']) || env.PULLER_PORT }).catch((err: unknown) => app.log.error({ err }, 'listen failed'));
} else {
  await app.listen({ host: '127.0.0.1', port: env.PULLER_PORT });
}
