import type { Pool } from 'pg';

/**
 * Run one SELECT read-only (ADR-0011, ADR-0014), as whatever login `pool`
 * uses (igw_explorer_app or igw_query_app: SELECT on curated.* and data.* only).
 *  - wrapped as a subquery with LIMIT/OFFSET, so only a single SELECT or WITH
 *    ... SELECT can run (the extended protocol also refuses several statements);
 *  - inside BEGIN READ ONLY with a statement timeout, always rolled back;
 *  - the connection is destroyed afterwards, so nothing it set can leak.
 * `sql` may reference $1..$n, which `values` fill (bind parameters).
 */
export class ReadOnlyQueryError extends Error {}

export async function runReadOnlySelect(
  pool: Pool,
  sql: string,
  values: unknown[],
  opts: { limit: number; offset?: number; timeoutMs: number },
): Promise<{ columns: string[]; rows: Record<string, unknown>[]; more: boolean }> {
  const limit = Math.trunc(opts.limit);
  const offset = Math.trunc(opts.offset ?? 0);
  if (!(limit >= 1 && limit <= 5000) || !(offset >= 0 && offset <= 10_000_000)) throw new ReadOnlyQueryError('Invalid page.');
  const timeout = Math.trunc(opts.timeoutMs);
  const client = await pool.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${timeout}`);
    const r = await client.query<Record<string, unknown>>({
      text: `SELECT * FROM (${sql}) AS saved_q LIMIT ${limit + 1} OFFSET ${offset}`,
      values,
    });
    return { columns: r.fields.map((f) => f.name), rows: r.rows.slice(0, limit), more: r.rows.length > limit };
  } catch (err) {
    throw new ReadOnlyQueryError(err instanceof Error ? err.message.slice(0, 300) : 'Query failed');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release(true);
  }
}
