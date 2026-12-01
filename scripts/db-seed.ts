/**
 * Load synthetic seed data.  Usage:  npm run db:seed
 * Currently seeds product_a (orders). Safe to run more than once.
 */
import { existsSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { databaseUrl, dbSource, describeDbUrl, pgConfig } from '@igw/core';

if (existsSync('.env')) process.loadEnvFile('.env');

let url: string;
try {
  url = databaseUrl('product_a', 'direct');
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

console.log(`Database source: ${dbSource()}`);
const client = new pg.Client(pgConfig(url));
try {
  await client.connect();
  await client.query(readFileSync('db/seed/product_a.sql', 'utf8'));
  const { rows } = await client.query<{ n: string }>('SELECT count(*) AS n FROM orders');
  console.log(`[product_a] ${describeDbUrl(url)}: orders now has ${rows[0]?.n ?? '?'} rows`);
} catch (err) {
  console.error(`[product_a] ${describeDbUrl(url)}: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
