/**
 * Local entry point: http://127.0.0.1:8001 (internal only, ADR-0002).
 * The admin UI dev server proxies /api here, so the browser sees one origin.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { pgConfig } from '@igw/core';
import { buildApp } from './app';
import { loadConfig } from './config';
import { createOidc } from './oidc';

const envFile = path.resolve(import.meta.dirname, '../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config = loadConfig();
const pool = new pg.Pool({ ...pgConfig(config.dbUrl), max: 5, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 });
const app = await buildApp({ config, pool, oidc: createOidc(config.oidc) });

const shutdown = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

await app.listen({ host: '127.0.0.1', port: config.port });
