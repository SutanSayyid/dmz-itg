import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';

export type Role = 'admin' | 'viewer';

export interface Session {
  idHash: Buffer;
  userSub: string;
  username: string;
  email: string | null;
  roles: Role[];
  csrfToken: string;
}

/** 256-bit random token, URL-safe. Used for session ids, login ids and CSRF tokens. */
export const randomToken = (): string => randomBytes(32).toString('base64url');
export const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest();

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Map the IdP groups claim to roles. Deny by default: a missing, malformed or
 * empty claim gives no roles. Admin implies viewer rights in route checks.
 */
export function mapRoles(groups: unknown, names: { admin: string; viewer: string }): Role[] {
  if (!Array.isArray(groups)) return [];
  const set = new Set(groups.filter((g): g is string => typeof g === 'string'));
  const roles: Role[] = [];
  if (set.has(names.admin)) roles.push('admin');
  if (set.has(names.viewer)) roles.push('viewer');
  return roles;
}

export async function createSession(
  pool: Pool,
  s: { userSub: string; username: string; email: string | undefined; roles: Role[]; ip: string; maxSeconds: number },
): Promise<{ token: string }> {
  const token = randomToken();
  await pool.query(
    `INSERT INTO admin_sessions (id_hash, user_sub, username, email, roles, csrf_token, expires_at, ip)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7), $8)`,
    [sha256(token), s.userSub, s.username, s.email ?? null, s.roles, randomToken(), s.maxSeconds, s.ip],
  );
  return { token };
}

/**
 * Load a session by cookie value and enforce idle and absolute expiry using
 * the database clock. Expired sessions are deleted. Touches last_seen_at at
 * most once a minute to keep writes low.
 */
export async function loadSession(pool: Pool, token: string, idleSeconds: number): Promise<Session | null> {
  const idHash = sha256(token);
  const { rows } = await pool.query<{
    user_sub: string;
    username: string;
    email: string | null;
    roles: Role[];
    csrf_token: string;
    dead: boolean;
    stale: boolean;
  }>(
    `SELECT user_sub, username, email, roles, csrf_token,
            (expires_at <= now() OR last_seen_at < now() - make_interval(secs => $2)) AS dead,
            (last_seen_at < now() - interval '60 seconds') AS stale
       FROM admin_sessions WHERE id_hash = $1`,
    [idHash, idleSeconds],
  );
  const row = rows[0];
  if (!row) return null;
  if (row.dead) {
    await pool.query('DELETE FROM admin_sessions WHERE id_hash = $1', [idHash]);
    return null;
  }
  if (row.stale) {
    await pool.query('UPDATE admin_sessions SET last_seen_at = now() WHERE id_hash = $1', [idHash]);
  }
  return {
    idHash,
    userSub: row.user_sub,
    username: row.username,
    email: row.email,
    roles: row.roles,
    csrfToken: row.csrf_token,
  };
}

export async function deleteSession(pool: Pool, idHash: Buffer): Promise<void> {
  await pool.query('DELETE FROM admin_sessions WHERE id_hash = $1', [idHash]);
}
