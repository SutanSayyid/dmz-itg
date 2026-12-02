import { randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { ensureAppLoginRole, generateApiKey, pgConfig, withCredentials } from '@igw/core';
import { buildDataApp, type DataAppDeps } from '../../apps/data-api/src/app';
import { loadConfig, type DataConfig } from '../../apps/data-api/src/config';
import { connectMigrated, testDbUrl } from './db';

/** Separate from igw_data_app so a test run never changes the dev app's password. */
const TEST_DATA_ROLE = 'igw_data_test';

export interface DataHarness {
  app: FastifyInstance;
  config: DataConfig;
  owner: pg.Client;
  logs: () => string;
  close: () => Promise<void>;
}

export async function startData(extraRoutes?: DataAppDeps['extraRoutes']): Promise<DataHarness> {
  const owner = await connectMigrated();
  const password = randomBytes(24).toString('base64url');
  await ensureAppLoginRole(owner, TEST_DATA_ROLE, 'igw_data', password);
  const config: DataConfig = {
    ...loadConfig({ ...process.env, DATA_API_DB_PASSWORD: password }),
    dbUrl: withCredentials(testDbUrl(), TEST_DATA_ROLE, password),
  };
  const pool = new pg.Pool({ ...pgConfig(config.dbUrl), max: 4 });
  // Saved queries run on a login that is a member of igw_query only (like igw_query_app).
  const queryPassword = randomBytes(24).toString('base64url');
  await ensureAppLoginRole(owner, 'igw_query_test', 'igw_query', queryPassword);
  const queryPool = new pg.Pool({ ...pgConfig(withCredentials(testDbUrl(), 'igw_query_test', queryPassword)), max: 2 });
  const logStream = new PassThrough();
  let text = '';
  logStream.on('data', (c: Buffer) => (text += c.toString()));
  const app = await buildDataApp({ config, pool, queryPool, logStream, ...(extraRoutes ? { extraRoutes } : {}) });
  return {
    app,
    config,
    owner,
    logs: () => text,
    close: async () => {
      await app.close();
      await pool.end();
      await queryPool.end();
      await owner.end();
    },
  };
}

let n = 0;
/**
 * A product with one live key and the given scopes, written directly as the
 * owner (the admin flows that create these are tested in Phase 2 tests).
 */
export async function seedProduct(
  h: DataHarness,
  opts: { scopes?: string[]; env?: 'dev' | 'prod'; rateLimit?: number } = {},
) {
  const env = opts.env ?? 'dev';
  const { rows } = await h.owner.query<{ id: string }>(
    `INSERT INTO products (name, owner_email, environment, created_by, rate_limit_per_min)
     VALUES ($1, 'owner@example.test', $2, 'test', $3) RETURNING id`,
    [`data-test ${Date.now().toString(36)}-${(n++).toString(36)}`, env, opts.rateLimit ?? 60],
  );
  const productId = rows[0]!.id;
  for (const scope of opts.scopes ?? []) {
    await h.owner.query(`INSERT INTO product_scopes (product_id, scope, granted_by) VALUES ($1, $2, 'test')`, [productId, scope]);
  }
  const key = await seedKey(h, productId, env);
  return { productId, ...key };
}

export async function seedKey(h: DataHarness, productId: string, env: 'dev' | 'prod' = 'dev') {
  const k = generateApiKey(env, h.config.pepper);
  const { rows } = await h.owner.query<{ id: string }>(
    `INSERT INTO api_keys (product_id, key_id, prefix, key_hash, expires_at, created_by)
     VALUES ($1, $2, $3, $4, now() + interval '30 days', 'test') RETURNING id`,
    [productId, k.keyId, k.prefix, k.hash],
  );
  return { keyRowId: rows[0]!.id, key: k.key, prefix: k.prefix };
}

export const get = (h: DataHarness, url: string, key?: string | null, headers: Record<string, string> = {}) =>
  h.app.inject({ method: 'GET', url, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers } });
