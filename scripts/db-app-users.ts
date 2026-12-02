/**
 * Create or update the LOGIN role each app connects as (least privilege, DESIGN 8).
 * Usage:  npm run db:app-users
 * Runs as the database owner over the direct connection. Passwords come from
 * .env (created by `npm run setup:env`); nothing is printed.
 * Roles are per Postgres cluster (per Neon branch), so this runs once, not per database.
 */
import { existsSync } from 'node:fs';
import pg from 'pg';
import { databaseUrl, dbSource, describeDbUrl, ensureAppLoginRole, ensureReadOnlyLogin, pgConfig, type GroupRole } from '@igw/core';

if (existsSync('.env')) process.loadEnvFile('.env');

const apps: { role: string; group: GroupRole; passwordVar: string }[] = [
  { role: 'igw_admin_app', group: 'igw_admin', passwordVar: 'ADMIN_API_DB_PASSWORD' },
  { role: 'igw_data_app', group: 'igw_data', passwordVar: 'DATA_API_DB_PASSWORD' },
  { role: 'igw_puller_app', group: 'igw_puller', passwordVar: 'PULLER_DB_PASSWORD' },
  { role: 'igw_explorer_app', group: 'igw_explorer', passwordVar: 'EXPLORER_DB_PASSWORD' },
  { role: 'igw_query_app', group: 'igw_query', passwordVar: 'QUERY_DB_PASSWORD' },
];

const url = databaseUrl('gateway', 'direct');
const client = new pg.Client(pgConfig(url));
let failed = false;
try {
  await client.connect();
  console.log(`Database source: ${dbSource()} (${describeDbUrl(url)})`);
  for (const a of apps) {
    const password = process.env[a.passwordVar];
    if (!password) {
      console.error(`${a.passwordVar} is not set. Run \`npm run setup:env -- --add-missing\`.`);
      failed = true;
      continue;
    }
    await ensureAppLoginRole(client, a.role, a.group, password);
    console.log(`${a.role}: LOGIN role ready, member of ${a.group}`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  failed = true;
} finally {
  await client.end().catch(() => undefined);
}

// The read-only login a pull connector uses on the product database (S25).
const readerPassword = process.env['PRODUCT_A_READER_PASSWORD'];
if (readerPassword) {
  const productUrl = databaseUrl('product_a', 'direct');
  const product = new pg.Client(pgConfig(productUrl));
  try {
    await product.connect();
    await ensureReadOnlyLogin(product, 'product_a_reader', readerPassword);
    console.log(`product_a_reader: read-only LOGIN role ready on ${describeDbUrl(productUrl)}`);
  } catch (err) {
    console.error(`product_a_reader: ${err instanceof Error ? err.message : String(err)}`);
    failed = true;
  } finally {
    await product.end().catch(() => undefined);
  }
} else {
  console.error('PRODUCT_A_READER_PASSWORD is not set. Run `npm run setup:env -- --add-missing`.');
  failed = true;
}
process.exit(failed ? 1 : 0);
