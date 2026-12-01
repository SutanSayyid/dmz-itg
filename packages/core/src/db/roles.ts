import type { ClientBase } from 'pg';

/** The NOLOGIN group roles created by migration 0001 (DESIGN 8). */
export const GROUP_ROLES = ['igw_admin', 'igw_data', 'igw_puller'] as const;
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
  const template = exists.rowCount
    ? 'ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT PASSWORD %L'
    : 'CREATE ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT PASSWORD %L';
  const { rows } = await client.query<{ stmt: string }>('SELECT format($1, $2::text, $3::text) AS stmt', [
    template,
    roleName,
    password,
  ]);
  await client.query(rows[0]!.stmt);

  const grant = await client.query<{ stmt: string }>('SELECT format($1, $2::text, $3::text) AS stmt', [
    'GRANT %I TO %I',
    group,
    roleName,
  ]);
  await client.query(grant.rows[0]!.stmt);
}
