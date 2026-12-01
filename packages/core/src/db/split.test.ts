import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { splitSql } from './split';

describe('splitSql', () => {
  it('splits on top-level semicolons only', () => {
    expect(splitSql(`SELECT 1; SELECT 'a;b'; SELECT "we;ird"; -- c;d\nSELECT 2 /* e;f */;`)).toEqual([
      'SELECT 1',
      "SELECT 'a;b'",
      'SELECT "we;ird"',
      'SELECT 2',
    ]);
  });

  it("keeps dollar-quoted bodies and '' escapes whole", () => {
    const sql = `CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'no; really';
END
$$;
DO $body$ BEGIN PERFORM 1; END $body$;
SELECT 'it''s; fine';`;
    const parts = splitSql(sql);
    expect(parts).toHaveLength(3);
    expect(parts[0]).toContain("RAISE EXCEPTION 'no; really';");
    expect(parts[1]).toBe('DO $body$ BEGIN PERFORM 1; END $body$');
    expect(parts[2]).toBe("SELECT 'it''s; fine'");
  });

  it('splits every migration file into statements that each start with a SQL keyword', () => {
    const root = path.resolve('db/migrations');
    for (const db of readdirSync(root)) {
      for (const file of readdirSync(path.join(root, db)).filter((f) => f.endsWith('.sql'))) {
        const parts = splitSql(readFileSync(path.join(root, db, file), 'utf8'));
        expect(parts.length, file).toBeGreaterThan(0);
        for (const p of parts) expect(p, `${file}: ${p.slice(0, 40)}`).toMatch(/^(CREATE|ALTER|GRANT|REVOKE|INSERT|DO|SELECT|COMMENT|DROP)\b/);
      }
    }
  });
});
