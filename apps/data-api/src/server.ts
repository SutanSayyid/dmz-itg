/**
 * Data API entry point.
 * - Locally: http://127.0.0.1:8000. In production this is the only component in
 *   the DMZ, behind IT's WAF/reverse proxy (ADR-0002).
 * - On Vercel (service `data`, public at /v1/*): runs as one function on Fluid compute.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { attachDatabasePool } from '@vercel/functions';
import pg from 'pg';
import { pgConfig } from '@igw/core';
import { buildDataApp } from './app';
import { loadConfig } from './config';

const onVercel = Boolean(process.env['VERCEL']);
const envFile = path.resolve(import.meta.dirname, '../../../.env');
if (!onVercel && existsSync(envFile)) process.loadEnvFile(envFile);

const config = loadConfig();
const pool = new pg.Pool({ ...pgConfig(config.dbUrl), max: 5, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
if (onVercel) attachDatabasePool(pool);
// Saved queries run on their own login (igw_query: read-only on curated.* and data.*).
const queryPool = config.queryDbUrl
  ? new pg.Pool({ ...pgConfig(config.queryDbUrl), max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000, query_timeout: 15_000 })
  : undefined;
if (onVercel && queryPool) attachDatabasePool(queryPool);
const app = await buildDataApp({ config, pool, ...(queryPool ? { queryPool } : {}) });

const shutdown = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

if (onVercel) {
  // Do NOT await: Vercel's runtime captures the server from listen() and the
  // promise never settles there, so awaiting it blocks module start-up forever.
  app.listen({ port: Number(process.env['PORT']) || config.port }).catch((err: unknown) => app.log.error({ err }, 'listen failed'));
} else {
  await app.listen({ host: '127.0.0.1', port: config.port });
}
