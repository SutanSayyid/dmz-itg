/**
 * Set up the Neon databases over Neon's HTTPS SQL endpoint, for machines that
 * cannot open Postgres connections (port 5432), such as a locked-down build
 * sandbox. Usage:  npm run neon:setup
 *
 * Same migration files and the same schema_migrations checksums as
 * `npm run db:migrate`, so either tool can be used afterwards. Each migration
 * file runs as ONE transaction (Neon batch). Then the app logins
 * (db:app-users) and the synthetic product_a seed. Prints no secrets.
 * Requires DATABASE_URL_UNPOOLED (from `neon env pull`) and the *_PASSWORD
 * variables in .env.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ClientBase } from 'pg';
import { databaseUrl, describeDbUrl, ensureAppLoginRole, ensureReadOnlyLogin, loadMigrations, splitSql } from '@igw/core';

if (existsSync('.env')) process.loadEnvFile('.env');

interface Result {
  rows: Record<string, unknown>[];
  rowCount: number | null;
}

/** One HTTPS call = one transaction holding every query in `queries`. */
async function batch(url: string, queries: { query: string; params?: unknown[] }[], readOnly = false): Promise<Result[]> {
  const host = new URL(url).hostname;
  const res = await fetch(`https://${host}/sql`, {
    method: 'POST',
    headers: {
      'Neon-Connection-String': url,
      'Content-Type': 'application/json',
      'Neon-Batch-Isolation-Level': 'ReadCommitted',
      'Neon-Batch-Read-Only': String(readOnly),
      'Neon-Batch-Deferrable': 'false',
    },
    body: JSON.stringify({ queries: queries.map((q) => ({ query: q.query, params: q.params ?? [] })) }),
  });
  const body = (await res.json()) as { results?: Result[]; message?: string };
  if (!res.ok || !body.results) throw new Error(`${describeDbUrl(url)}: HTTP ${res.status}: ${body.message ?? 'error'}`);
  return body.results;
}

/** Minimal pg-client stand-in (single statements, no transactions) for the role helpers. */
const httpClient = (url: string) =>
  ({
    query: async (text: string, params: unknown[] = []) => (await batch(url, [{ query: text, params }]))[0]!,
  }) as unknown as ClientBase;

async function migrate(name: string, url: string, dir: string) {
  const files = await loadMigrations(path.resolve(dir));
  await batch(url, [
    { query: 'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())' },
    { query: 'REVOKE ALL ON schema_migrations FROM PUBLIC' },
  ]);
  const [applied] = await batch(url, [{ query: 'SELECT name, checksum FROM schema_migrations' }], true);
  const done = new Map(applied!.rows.map((r) => [String(r['name']), String(r['checksum'])]));
  for (const [file, sum] of done) {
    const f = files.find((m) => m.name === file);
    if (!f) throw new Error(`[${name}] ${file} is applied but missing from ${dir}`);
    if (f.checksum !== sum) throw new Error(`[${name}] ${file} changed after it was applied (checksum mismatch)`);
  }
  const todo = files.filter((m) => !done.has(m.name));
  for (const m of todo) {
    await batch(url, [
      ...splitSql(m.sql).map((query) => ({ query })),
      { query: 'INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', params: [m.name, m.checksum] },
    ]);
  }
  console.log(`[${name}] ${describeDbUrl(url)}: applied ${todo.length} (${todo.map((m) => m.name).join(', ') || 'none'}), already applied ${done.size}`);
}

const need = (v: string) => {
  const value = process.env[v];
  if (!value) throw new Error(`${v} is not set. Run \`npm run setup:env -- --add-missing\`.`);
  return value;
};

const gateway = databaseUrl('gateway', 'direct');
const product = databaseUrl('product_a', 'direct');
await migrate('gateway', gateway, 'db/migrations/gateway');
await migrate('test', databaseUrl('gateway_test', 'direct'), 'db/migrations/gateway');
await migrate('landing', databaseUrl('landing', 'direct'), 'db/migrations/landing');
await migrate('product_a', product, 'db/migrations/product_a');

const g = httpClient(gateway);
for (const [role, group, pw] of [
  ['igw_admin_app', 'igw_admin', 'ADMIN_API_DB_PASSWORD'],
  ['igw_data_app', 'igw_data', 'DATA_API_DB_PASSWORD'],
  ['igw_puller_app', 'igw_puller', 'PULLER_DB_PASSWORD'],
  ['igw_explorer_app', 'igw_explorer', 'EXPLORER_DB_PASSWORD'],
  ['igw_query_app', 'igw_query', 'QUERY_DB_PASSWORD'],
] as const) {
  await ensureAppLoginRole(g, role, group, need(pw));
  console.log(`${role}: LOGIN role ready, member of ${group}`);
}
await ensureReadOnlyLogin(httpClient(product), 'product_a_reader', need('PRODUCT_A_READER_PASSWORD'));
console.log('product_a_reader: read-only LOGIN role ready');

await batch(product, splitSql(readFileSync('db/seed/product_a.sql', 'utf8')).map((query) => ({ query })));
const [count] = await batch(product, [{ query: 'SELECT count(*)::int AS n FROM orders' }], true);
console.log(`[product_a] orders: ${String(count!.rows[0]!['n'])} rows`);
