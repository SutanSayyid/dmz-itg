import path from 'node:path';
import pg from 'pg';
import { expect } from 'vitest';
import { databaseName, databaseUrl, migrate, pgConfig } from '@igw/core';

export const GATEWAY_MIGRATIONS = path.resolve('db/migrations/gateway');

/**
 * URL of the throwaway test database (direct connection: tests use SET ROLE
 * and savepoints). Guarded so tests can never run against a real database by
 * accident: the database name must end in "_test".
 */
export function testDbUrl(): string {
  let url: string;
  try {
    url = databaseUrl('gateway_test', 'direct');
  } catch (err) {
    throw new Error(
      `${err instanceof Error ? err.message : String(err)} Locally: \`npm run setup:env\` then \`npm run infra:up\`. ` +
        'For Neon: see docs/NEON_SETUP.md.',
      { cause: err },
    );
  }
  const name = databaseName(url);
  if (!name?.endsWith('_test')) {
    throw new Error(`Refusing to run tests: TEST_GATEWAY_DB_URL database must end in "_test" (got "${name ?? '?'}").`);
  }
  return url;
}

/** Connect to the test DB and bring it to the latest schema. */
export async function connectMigrated(): Promise<pg.Client> {
  const client = new pg.Client(pgConfig(testDbUrl()));
  await client.connect();
  await migrate(client, GATEWAY_MIGRATIONS);
  return client;
}

/** Run a statement that must fail, without aborting the surrounding transaction. */
export async function expectRejected(
  client: pg.ClientBase,
  sql: string,
  params: unknown[],
  message: RegExp,
): Promise<void> {
  await client.query('SAVEPOINT expect_rejected');
  await expect(client.query(sql, params)).rejects.toThrow(message);
  await client.query('ROLLBACK TO SAVEPOINT expect_rejected');
}

/** Insert a product as the owner role and return its id. */
export async function insertProduct(client: pg.ClientBase, name: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO products (name, owner_email, environment, created_by)
     VALUES ($1, 'owner@example.test', 'dev', 'test') RETURNING id`,
    [name],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('insert failed');
  return id;
}
