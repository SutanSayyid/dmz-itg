/**
 * Apply migrations.  Usage:  npm run db:migrate -- <target>
 *   gateway | landing | product_a | test | all   (all = gateway, landing, product_a)
 *
 * Uses the matching *_DB_URL from the environment or .env. With Neon, use the
 * direct (non-pooled) connection string for migrations.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { describeDbUrl, migrate } from '@igw/core';

if (existsSync('.env')) process.loadEnvFile('.env');

const targets = {
  gateway: { env: 'GATEWAY_DB_URL', dir: 'db/migrations/gateway' },
  test: { env: 'TEST_GATEWAY_DB_URL', dir: 'db/migrations/gateway' },
  landing: { env: 'LANDING_DB_URL', dir: 'db/migrations/landing' },
  product_a: { env: 'PRODUCT_A_DB_URL', dir: 'db/migrations/product_a' },
} as const;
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

let failed = false;
for (const name of selected) {
  const { env, dir } = targets[name];
  const url = process.env[env];
  if (!url) {
    console.error(`[${name}] ${env} is not set. Skipping.`);
    failed = true;
    continue;
  }
  const client = new pg.Client({ connectionString: url });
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
