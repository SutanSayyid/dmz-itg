import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadMigrations, migrate } from '@igw/core';
import { GATEWAY_MIGRATIONS, connectMigrated } from '../helpers/db';

describe('migration runner', () => {
  let client: pg.Client;
  let scratch: string;

  beforeAll(async () => {
    client = await connectMigrated();
    scratch = mkdtempSync(path.join(tmpdir(), 'igw-migrations-'));
  });
  afterAll(async () => {
    await client.end();
    rmSync(scratch, { recursive: true, force: true });
  });

  it('is idempotent: a second run applies nothing', async () => {
    const result = await migrate(client, GATEWAY_MIGRATIONS);
    expect(result.applied).toEqual([]);
    expect(result.alreadyApplied).toContain('0001_init.sql');
  });

  it('refuses to run when an applied migration file was edited', async () => {
    const dir = path.join(scratch, 'edited');
    cpSync(GATEWAY_MIGRATIONS, dir, { recursive: true });
    writeFileSync(path.join(dir, '0001_init.sql'), '-- tampered\n', { flag: 'a' });
    await expect(migrate(client, dir)).rejects.toThrow(/checksum mismatch/);
  });

  it('refuses to run when an applied migration file is missing', async () => {
    const dir = path.join(scratch, 'empty');
    cpSync(GATEWAY_MIGRATIONS, dir, { recursive: true, filter: (src) => !src.endsWith('0001_init.sql') });
    await expect(migrate(client, dir)).rejects.toThrow(/file is missing/);
  });

  it('rejects files that contain their own transaction control', async () => {
    const dir = path.join(scratch, 'txcontrol');
    cpSync(GATEWAY_MIGRATIONS, dir, { recursive: true });
    writeFileSync(path.join(dir, '9999_bad.sql'), 'BEGIN;\nSELECT 1;\nCOMMIT;\n');
    await expect(loadMigrations(dir)).rejects.toThrow(/transaction control/);
  });

  it('accepts PL/pgSQL BEGIN blocks', async () => {
    const migrations = await loadMigrations(GATEWAY_MIGRATIONS);
    expect(migrations.map((m) => m.name)).toContain('0001_init.sql');
  });
});
