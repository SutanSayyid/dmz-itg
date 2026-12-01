/**
 * Create or update the LOGIN role each app connects as (least privilege, DESIGN 8).
 * Usage:  npm run db:app-users
 * Runs as the database owner over the direct connection. Passwords come from
 * .env (created by `npm run setup:env`); nothing is printed.
 * Roles are per Postgres cluster (per Neon branch), so this runs once, not per database.
 */
import { existsSync } from 'node:fs';
import pg from 'pg';
import { databaseUrl, dbSource, describeDbUrl, ensureAppLoginRole, pgConfig, type GroupRole } from '@igw/core';

if (existsSync('.env')) process.loadEnvFile('.env');

const apps: { role: string; group: GroupRole; passwordVar: string }[] = [
  { role: 'igw_admin_app', group: 'igw_admin', passwordVar: 'ADMIN_API_DB_PASSWORD' },
  { role: 'igw_data_app', group: 'igw_data', passwordVar: 'DATA_API_DB_PASSWORD' },
  { role: 'igw_puller_app', group: 'igw_puller', passwordVar: 'PULLER_DB_PASSWORD' },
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
process.exit(failed ? 1 : 0);
