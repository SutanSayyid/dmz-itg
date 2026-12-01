/**
 * Apply migrations.  Usage:  npm run db:migrate -- <target>
 *   gateway | landing | product_a | test | all   (all = gateway, landing, product_a)
 *
 * Always uses the DIRECT connection (Neon: DATABASE_URL_UNPOOLED), never the
 * pooler: migrations need session state. Database source: see
 * packages/core/src/db/config.ts (Neon by default if its URL is present).
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { databaseUrl, dbSource, describeDbUrl, migrate, pgConfig, type DatabaseName } from '@igw/core';

if (existsSync('.env')) process.loadEnvFile('.env');

const targets = {
  gateway: { db: 'gateway', dir: 'db/migrations/gateway' },
  test: { db: 'gateway_test', dir: 'db/migrations/gateway' },
  landing: { db: 'landing', dir: 'db/migrations/landing' },
  product_a: { db: 'product_a', dir: 'db/migrations/product_a' },
} as const satisfies Record<string, { db: DatabaseName; dir: string }>;
type Target = keyof typeof targets;

const arg = process.argv[2];
const selected: Target[] =
  arg === 'all'
    ? ['gateway', 'landing', 'product_a']
    : arg && arg in targets
      ? [arg as Target]
      : [];

if (selected.length === 0) {
  console.error(`Usage: npm run db:migrate -- <${[...Object.keys(targets), 'all'].join(' | ')}>`);
  process.exit(2);
}

console.log(`Database source: ${dbSource()}`);
let failed = false;
for (const name of selected) {
  const { db, dir } = targets[name];
  let url: string;
  try {
    url = databaseUrl(db, 'direct');
  } catch (err) {
    console.error(`[${name}] ${err instanceof Error ? err.message : String(err)}`);
    failed = true;
    continue;
  }
  const client = new pg.Client(pgConfig(url));
  try {
    await client.connect();
    const result = await migrate(client, path.resolve(dir));
    console.log(
      `[${name}] ${describeDbUrl(url)}: applied ${result.applied.length} (${result.applied.join(', ') || 'none'}), ` +
        `already applied ${result.alreadyApplied.length}`,
    );
  } catch (err) {
    console.error(`[${name}] ${describeDbUrl(url)}: ${err instanceof Error ? err.message : String(err)}`);
    failed = true;
  } finally {
    await client.end().catch(() => undefined);
  }
}
process.exit(failed ? 1 : 0);
