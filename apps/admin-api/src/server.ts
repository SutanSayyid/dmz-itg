/**
 * Entry point.
 * - Locally: http://127.0.0.1:8001 (internal only, ADR-0002). The admin UI dev
 *   server proxies /api here, so the browser sees one origin (ADR-0008).
 * - On Vercel (services, see vercel.json): Vercel detects this file, runs the
 *   app as one function on Fluid compute and routes public /api/* here with the
 *   path unchanged. Configuration comes from the project's environment
 *   variables; with no valid OIDC issuer, loadConfig throws and the API fails
 *   closed (every request errors) rather than running without login.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { attachDatabasePool } from '@vercel/functions';
import pg from 'pg';
import { pgConfig } from '@igw/core';
import { buildApp } from './app';
import { loadConfig } from './config';
import { createOidc } from './oidc';

const onVercel = Boolean(process.env['VERCEL']);

const envFile = path.resolve(import.meta.dirname, '../../../.env');
if (!onVercel && existsSync(envFile)) process.loadEnvFile(envFile);

const config = loadConfig();
const pool = new pg.Pool({ ...pgConfig(config.dbUrl), max: 5, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
// On Fluid compute, release idle connections before an instance is suspended (Neon + Vercel guidance), below.
// Explore runs on its own login (member of igw_explorer only), with client-side and server-side timeouts.
const explorer = config.explorerDbUrl
  ? new pg.Pool({ ...pgConfig(config.explorerDbUrl), max: 3, statement_timeout: 5000, query_timeout: 8000, connectionTimeoutMillis: 10_000 })
  : undefined;
if (onVercel) {
  attachDatabasePool(pool);
  if (explorer) attachDatabasePool(explorer);
}
const app = await buildApp({ config, pool, oidc: createOidc(config.oidc), ...(explorer ? { explorer } : {}) });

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
