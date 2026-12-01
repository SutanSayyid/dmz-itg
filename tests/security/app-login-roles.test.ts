/**
 * T10 (least privilege, DESIGN 8): the helper that creates or updates app
 * logins refuses to leave a login with elevated attributes. On Neon the owner
 * is not a superuser and cannot restate NOSUPERUSER on ALTER, so the helper
 * checks the attributes afterwards instead of setting them.
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureAppLoginRole } from '@igw/core';
import { connectMigrated } from '../helpers/db';

describe('app login roles are never privileged', () => {
  let owner: pg.Client;
  const role = 'igw_priv_check_test';
  const pw = () => randomBytes(24).toString('base64url');

  beforeAll(async () => {
    owner = await connectMigrated();
  });
  afterAll(async () => {
    await owner.query(`ALTER ROLE ${role} NOCREATEDB NOCREATEROLE`).catch(() => undefined);
    await owner.end();
  });

  it('creates an unprivileged login, and refuses an existing login that can create databases or roles', async () => {
    await ensureAppLoginRole(owner, role, 'igw_explorer', pw());
    const { rows } = await owner.query<{ rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean }>(
      'SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = $1',
      [role],
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolcreatedb: false, rolcreaterole: false });

    await owner.query(`ALTER ROLE ${role} CREATEDB`);
    await expect(ensureAppLoginRole(owner, role, 'igw_explorer', pw())).rejects.toThrow(/elevated attributes/);
    await owner.query(`ALTER ROLE ${role} NOCREATEDB CREATEROLE`);
    await expect(ensureAppLoginRole(owner, role, 'igw_explorer', pw())).rejects.toThrow(/elevated attributes/);
    await owner.query(`ALTER ROLE ${role} NOCREATEROLE`);
    await expect(ensureAppLoginRole(owner, role, 'igw_explorer', pw())).resolves.toBeUndefined();
  });
});
