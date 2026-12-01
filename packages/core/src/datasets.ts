/** Dataset names, page sizes and the opaque keyset cursor. Definitions live in query.ts. */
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
