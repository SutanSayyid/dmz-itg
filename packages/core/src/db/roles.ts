import type { ClientBase } from 'pg';

/** The NOLOGIN group roles created by migration 0001 (DESIGN 8). */
export const GROUP_ROLES = ['igw_admin', 'igw_data', 'igw_puller', 'igw_explorer', 'igw_query'] as const;
export type GroupRole = (typeof GROUP_ROLES)[number];

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Create or update a LOGIN role for one app and make it a member of exactly
 * one group role. Run as the database owner, never by an app.
 *
 * DDL cannot take bind parameters, so the statement is built by Postgres
 * itself with format(%I, %L): identifier and literal quoting are done
 * server-side, not by string concatenation here.
 */
export async function ensureAppLoginRole(
  client: ClientBase,
  roleName: string,
  group: GroupRole,
  password: string,
): Promise<void> {
  if (!ROLE_NAME.test(roleName)) throw new Error(`Invalid role name: ${roleName}`);
  if (!GROUP_ROLES.includes(group)) throw new Error(`Invalid group role: ${String(group)}`);
  if (password.length < 24) throw new Error('App DB password must be at least 24 characters');

  const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [roleName]);
  // ALTER only sets login + password: a non-superuser owner (Neon) may not even
  // restate NOSUPERUSER. The attributes are checked right after instead.
  const template = exists.rowCount
    ? 'ALTER ROLE %I WITH LOGIN INHERIT PASSWORD %L'
    : 'CREATE ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT PASSWORD %L';
  const { rows } = await client.query<{ stmt: string }>('SELECT format($1, $2::text, $3::text) AS stmt', [
    template,
    roleName,
    password,
  ]);
  await client.query(rows[0]!.stmt);
  await assertUnprivileged(client, roleName);

  const grant = await client.query<{ stmt: string }>('SELECT format($1, $2::text, $3::text) AS stmt', [
    'GRANT %I TO %I',
    group,
    roleName,
  ]);
  await client.query(grant.rows[0]!.stmt);
}

/** Refuse an app/reader login that can create roles or databases, bypass RLS, replicate, or is a superuser. */
async function assertUnprivileged(client: ClientBase, roleName: string): Promise<void> {
  const { rows } = await client.query<{ bad: boolean }>(
    'SELECT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) AS bad FROM pg_roles WHERE rolname = $1',
    [roleName],
  );
  if (rows[0]?.bad !== false) {
    throw new Error(`Role ${roleName} has elevated attributes (superuser/createrole/createdb/replication/bypassrls). Fix it as the database owner before continuing.`);
  }
}

/**
 * A LOGIN role that can only read tables in `public` (the product side of a
 * pull connector, ADR-0005). Run as the product database's owner.
 * Statements are built by Postgres format(%I, %L), not by string concatenation.
 */
export async function ensureReadOnlyLogin(client: ClientBase, roleName: string, password: string): Promise<void> {
  if (!ROLE_NAME.test(roleName)) throw new Error(`Invalid role name: ${roleName}`);
  if (password.length < 24) throw new Error('Password must be at least 24 characters');
  const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [roleName]);
  const create = exists.rowCount
    ? 'ALTER ROLE %I WITH LOGIN PASSWORD %L'
    : 'CREATE ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L';
  const one = await client.query<{ stmt: string }>('SELECT format($1, $2::text, $3::text) AS stmt', [create, roleName, password]);
  await client.query(one.rows[0]!.stmt);
  await assertUnprivileged(client, roleName);
  for (const tpl of ['GRANT USAGE ON SCHEMA public TO %I', 'GRANT SELECT ON ALL TABLES IN SCHEMA public TO %I']) {
    const { rows } = await client.query<{ stmt: string }>('SELECT format($1, $2::text) AS stmt', [tpl, roleName]);
    await client.query(rows[0]!.stmt);
  }
}
