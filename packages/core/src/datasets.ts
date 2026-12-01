/**
 * The data API's dataset allowlist in code (DESIGN 5, T3/T6).
 *
 * Every query is a fixed string written here. Nothing from the request is ever
 * put into SQL text: the dataset name only selects one of these entries, and
 * the cursor and page size are bind parameters. A dataset must also be listed
 * in the `datasets` table (what admins can grant) to be served.
 */
export interface DatasetQuery {
  /** Columns returned to callers, in order. Never includes row_id. */
  columns: readonly string[];
  /** $1 = after row_id (exclusive), $2 = page size + 1. Must select row_id plus the columns. */
  sql: string;
}

export const DATASET_QUERIES: Readonly<Record<string, DatasetQuery>> = {
  sales_summary: {
    columns: ['month', 'region', 'order_count', 'total_amount_idr'],
    sql: `SELECT row_id, to_char(month, 'YYYY-MM') AS month, region, order_count, total_amount_idr::text AS total_amount_idr
            FROM curated.sales_summary WHERE row_id > $1 ORDER BY row_id LIMIT $2`,
  },
  regional_targets: {
    columns: ['year', 'region', 'target_amount_idr'],
    sql: `SELECT row_id, year, region, target_amount_idr::text AS target_amount_idr
            FROM curated.regional_targets WHERE row_id > $1 ORDER BY row_id LIMIT $2`,
  },
};

export const DATASET_NAME = /^[a-z][a-z0-9_]{0,62}$/;
export const MAX_PAGE_SIZE = 500;
export const DEFAULT_PAGE_SIZE = 100;

/** Opaque cursor: base64url of the last row_id. Anything else is a 400 (S16). */
export function encodeCursor(rowId: string | number): string {
  return Buffer.from(`r:${rowId}`).toString('base64url');
}

export function decodeCursor(cursor: string): bigint | null {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(cursor)) return null;
  const m = /^r:([1-9][0-9]{0,17})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  return m ? BigInt(m[1]!) : null;
}
