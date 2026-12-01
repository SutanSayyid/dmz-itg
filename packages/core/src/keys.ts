import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

/**
 * API keys (ADR-0004, DESIGN 6).
 * Format: igw_<env>_<keyId>_<secret>
 *   keyId  = 12 base62 chars, public, used to find the row
 *   secret = 43 base62 chars (~256 bits)
 * Stored: HMAC-SHA256(pepper, full key). The pepper lives outside the database.
 */

export type KeyEnv = 'dev' | 'prod';
export const KEY_PATTERN = /^igw_(dev|prod)_([A-Za-z0-9]{12})_([A-Za-z0-9]{43})$/;
export const KEY_ID_LENGTH = 12;
export const SECRET_LENGTH = 43;
export const MAX_LIVE_KEYS = 2;

const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Uniform base62: bytes >= 248 (= 4 * 62) are discarded so there is no modulo bias. */
export function randomBase62(length: number): string {
  let out = '';
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b >= 248) continue;
      out += B62[b % 62];
      if (out.length === length) break;
    }
  }
  return out;
}

export function parsePepper(base64: string | undefined): Buffer {
  if (!base64) throw new Error('API_KEY_PEPPER is not set');
  const pepper = Buffer.from(base64, 'base64');
  if (pepper.length < 32) throw new Error('API_KEY_PEPPER must decode to at least 32 bytes');
  return pepper;
}

export function hashApiKey(pepper: Buffer, key: string): Buffer {
  return createHmac('sha256', pepper).update(key, 'utf8').digest();
}

export interface NewKey {
  /** The full key. Returned to the admin exactly once, never stored or logged. */
  key: string;
  keyId: string;
  prefix: string;
  hash: Buffer;
}

export function generateApiKey(env: KeyEnv, pepper: Buffer): NewKey {
  const keyId = randomBase62(KEY_ID_LENGTH);
  const prefix = `igw_${env}_${keyId}`;
  const key = `${prefix}_${randomBase62(SECRET_LENGTH)}`;
  return { key, keyId, prefix, hash: hashApiKey(pepper, key) };
}

/**
 * Change-hook tokens for Google Sheet connectors (ADR-0013): `igw_hook_<keyId>_<secret>`.
 * Same strength and storage as API keys (HMAC with the pepper), different prefix so a
 * hook token can never be used as an API key or the other way round.
 */
export const HOOK_PATTERN = /^igw_hook_([A-Za-z0-9]{12})_([A-Za-z0-9]{43})$/;
export function generateHookToken(pepper: Buffer): NewKey {
  const keyId = randomBase62(KEY_ID_LENGTH);
  const prefix = `igw_hook_${keyId}`;
  const key = `${prefix}_${randomBase62(SECRET_LENGTH)}`;
  return { key, keyId, prefix, hash: hashApiKey(pepper, key) };
}

/** SQL expression for the status a person should see: expiry is derived, not stored. */
export const EFFECTIVE_STATUS_SQL = `CASE WHEN k.status = 'revoked' THEN 'revoked'
  WHEN k.expires_at <= now() THEN 'expired' ELSE k.status END`;

export interface VerifiedKey {
  apiKeyId: string;
  productId: string;
  prefix: string;
  scopes: string[];
}

const DUMMY_HASH = Buffer.alloc(32);

/**
 * Verify a presented key (data API, Phase 3). Returns null for ANY problem:
 * malformed, unknown, wrong secret, revoked, expired, product disabled. The
 * caller answers every null with the same 401, so an attacker cannot tell
 * which (S3). The HMAC and compare run even when no row exists, to keep
 * timing similar. No cache: revocation applies on the next request (S4).
 */
export async function verifyApiKey(db: Pool | PoolClient, pepper: Buffer, presented: unknown): Promise<VerifiedKey | null> {
  if (typeof presented !== 'string' || presented.length > 128) return null;
  const m = KEY_PATTERN.exec(presented);
  const computed = hashApiKey(pepper, presented);
  if (!m) {
    timingSafeEqual(computed, DUMMY_HASH);
    return null;
  }
  const { rows } = await db.query<{
    id: string;
    product_id: string;
    prefix: string;
    key_hash: Buffer;
    usable: boolean;
  }>(
    `SELECT k.id, k.product_id, k.prefix, k.key_hash,
            (k.status IN ('active', 'rotating') AND k.expires_at > now() AND p.disabled_at IS NULL) AS usable
       FROM api_keys k JOIN products p ON p.id = k.product_id
      WHERE k.key_id = $1`,
    [m[2]],
  );
  const row = rows[0];
  const matches = timingSafeEqual(computed, row?.key_hash.length === 32 ? row.key_hash : DUMMY_HASH);
  if (!row || !matches || !row.usable || row.prefix !== `igw_${m[1]}_${m[2]}`) return null;

  const scopes = await db.query<{ scope: string }>('SELECT scope FROM product_scopes WHERE product_id = $1', [row.product_id]);
  return { apiKeyId: row.id, productId: row.product_id, prefix: row.prefix, scopes: scopes.rows.map((r) => r.scope) };
}
