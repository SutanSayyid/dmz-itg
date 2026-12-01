import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ClientBase } from 'pg';

/**
 * Minimal forward-only migration runner.
 *
 * Why not a library: migrations are plain .sql files so IT reviewers can read
 * exactly what runs, and this is ~100 lines with no extra dependency.
 *
 * Rules:
 * - Files are named NNNN_description.sql and applied in name order.
 * - Each file runs in its own transaction, so it must not contain BEGIN/COMMIT.
 * - Applied files are recorded with a SHA-256 checksum. Editing an applied file
 *   is refused: write a new migration instead.
 * - A transaction-scoped advisory lock stops two runners applying the same file.
 *   It is transaction-scoped (not session-scoped) so it also behaves on a
 *   connection pooler, but use a direct connection for migrations anyway.
 */

export interface Migration {
  name: string;
  sql: string;
  checksum: string;
}

export interface MigrationResult {
  applied: string[];
  alreadyApplied: string[];
}

const FILE_PATTERN = /^\d{4}_[a-z0-9_]+\.sql$/;
// A PL/pgSQL block's BEGIN has no semicolon after it; a transaction BEGIN does.
const TX_CONTROL = /^\s*(BEGIN\s*(TRANSACTION|WORK)?\s*;|COMMIT\b|ROLLBACK\b|START\s+TRANSACTION\b)/im;
// Arbitrary constant identifying "gateway migration" advisory locks.
const LOCK_KEY = 726_119_001;

export async function loadMigrations(dir: string): Promise<Migration[]> {
  const entries = await readdir(dir);
  const files = entries.filter((f) => f.endsWith('.sql')).sort();
  const migrations: Migration[] = [];
  for (const name of files) {
    if (!FILE_PATTERN.test(name)) {
      throw new Error(`Migration file name must look like 0001_description.sql: ${name}`);
    }
    const sql = await readFile(path.join(dir, name), 'utf8');
    if (TX_CONTROL.test(sql)) {
      throw new Error(`Migration ${name} must not contain transaction control (BEGIN/COMMIT/ROLLBACK)`);
    }
    migrations.push({ name, sql, checksum: createHash('sha256').update(sql).digest('hex') });
  }
  return migrations;
}

export async function migrate(client: ClientBase, dir: string): Promise<MigrationResult> {
  const migrations = await loadMigrations(dir);

  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  await client.query('REVOKE ALL ON schema_migrations FROM PUBLIC');

  // Refuse to run if history and files disagree, before changing anything.
  const { rows } = await client.query<{ name: string; checksum: string }>(
    'SELECT name, checksum FROM schema_migrations ORDER BY name',
  );
  const byName = new Map(migrations.map((m) => [m.name, m]));
  for (const row of rows) {
    const file = byName.get(row.name);
    if (!file) {
      throw new Error(`Database has migration ${row.name} applied but the file is missing from ${dir}`);
    }
    if (file.checksum !== row.checksum) {
      throw new Error(
        `Migration ${row.name} was changed after it was applied (checksum mismatch). Write a new migration instead.`,
      );
    }
  }

  const result: MigrationResult = { applied: [], alreadyApplied: [] };
  for (const m of migrations) {
    await client.query('BEGIN');
    try {
      await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
      const existing = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [m.name]);
      if (existing.rowCount && existing.rowCount > 0) {
        await client.query('ROLLBACK');
        result.alreadyApplied.push(m.name);
        continue;
      }
      // Static file content, no interpolation: simple-query protocol allows several statements.
      await client.query(m.sql);
      await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [m.name, m.checksum]);
      await client.query('COMMIT');
      result.applied.push(m.name);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${m.name} failed: ${err instanceof Error ? err.message : String(err)}`, {
        cause: err,
      });
    }
  }
  return result;
}
