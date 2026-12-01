import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { ensureAppLoginRole, ensureReadOnlyLogin, pgConfig, withCredentials } from '@igw/core';
import type { PullerDeps } from '../../apps/puller/src/run';
import { testDbUrl } from './db';

/** Same server as the test gateway DB, another database (name must end in _test). */
export function siblingDbUrl(name: string): string {
  if (!name.endsWith('_test')) throw new Error('test databases must end in _test');
  const u = new URL(testDbUrl());
  u.pathname = `/${name}`;
  return u.toString();
}

async function ensureDatabase(owner: pg.ClientBase, name: string) {
  const { rowCount } = await owner.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!rowCount) {
    const { rows } = await owner.query<{ stmt: string }>('SELECT format($1, $2::text) AS stmt', ['CREATE DATABASE %I', name]);
    await owner.query(rows[0]!.stmt);
  }
}

export interface PullerFixture {
  deps: PullerDeps;
  product: pg.Client;
  landing: pg.Client;
  conn: { host: string; port: number; database: string; ssl: boolean };
  reader: { username: string; password: string };
  writer: { username: string; password: string };
  close: () => Promise<void>;
}

/**
 * A product database with a contracted table (orders), a non-contracted one
 * (internal_notes) and a table whose column type is a hostile domain name,
 * plus a read-only and a writable login; and an empty landing database.
 */
export async function startPuller(owner: pg.ClientBase, encryptionKey: Buffer): Promise<PullerFixture> {
  await ensureDatabase(owner, 'igw_product_test');
  await ensureDatabase(owner, 'igw_landing_test');

  const product = new pg.Client(pgConfig(siblingDbUrl('igw_product_test')));
  await product.connect();
  await product.query(`
    CREATE TABLE IF NOT EXISTS orders (order_id uuid PRIMARY KEY, created_at timestamptz NOT NULL, region text NOT NULL, amount numeric(14,2) NOT NULL);
    CREATE TABLE IF NOT EXISTS internal_notes (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, note text NOT NULL);
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'evil); drop table orders; --') THEN
        CREATE DOMAIN "evil); drop table orders; --" AS text;
      END IF;
    END $$;
    CREATE TABLE IF NOT EXISTS weird (id integer, payload "evil); drop table orders; --");
    TRUNCATE orders, internal_notes, weird;
    INSERT INTO orders SELECT gen_random_uuid(), now() - g * interval '1 hour', (ARRAY['Jakarta','Medan'])[1 + g % 2], (g * 1000.5)::numeric(14,2)
      FROM generate_series(1, 25) g;
    INSERT INTO internal_notes (note) VALUES ('do not copy me');
  `);
  const reader = { username: 'igw_reader_test', password: randomBytes(24).toString('base64url') };
  const writer = { username: 'igw_writer_test', password: randomBytes(24).toString('base64url') };
  await ensureReadOnlyLogin(product, reader.username, reader.password);
  await ensureReadOnlyLogin(product, writer.username, writer.password);
  await product.query('GRANT INSERT ON orders TO igw_writer_test');

  const landing = new pg.Client(pgConfig(siblingDbUrl('igw_landing_test')));
  await landing.connect();

  const pullerPassword = randomBytes(24).toString('base64url');
  await ensureAppLoginRole(owner, 'igw_puller_test', 'igw_puller', pullerPassword);
  const deps: PullerDeps = {
    gateway: new pg.Pool({ ...pgConfig(withCredentials(testDbUrl(), 'igw_puller_test', pullerPassword)), max: 2 }),
    landing: new pg.Pool({ ...pgConfig(siblingDbUrl('igw_landing_test')), max: 2 }),
    encryptionKey,
  };

  const u = new URL(testDbUrl());
  const sslmode = u.searchParams.get('sslmode');
  return {
    deps,
    product,
    landing,
    conn: { host: u.hostname, port: Number(u.port || 5432), database: 'igw_product_test', ssl: Boolean(sslmode && sslmode !== 'disable') },
    reader,
    writer,
    close: async () => {
      await deps.gateway.end();
      await deps.landing.end();
      await product.end();
      await landing.end();
    },
  };
}
