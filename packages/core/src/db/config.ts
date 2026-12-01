import type { ClientConfig } from 'pg';

/**
 * Where each database lives, resolved from environment variables.
 *
 * Two sources:
 * - "neon": Neon provides one connection string per branch (`neon env pull`,
 *   or the Neon-Vercel integration): DATABASE_URL (pooled, for app traffic)
 *   and DATABASE_URL_UNPOOLED (direct, for migrations and session state).
 *   Our four databases live on that branch, so their URLs are derived by
 *   swapping the database name.
 * - "local": one explicit URL per database (docker compose, see setup-env).
 *
 * Default: "neon" if a Neon URL is present, else "local". Force either with
 * IGW_DB_SOURCE=neon|local.
 */

export const DATABASES = ['gateway', 'gateway_test', 'landing', 'product_a'] as const;
export type DatabaseName = (typeof DATABASES)[number];
export type DbSource = 'neon' | 'local';
/** direct: migrations, SET ROLE, transactions with session state. pooled: request traffic. */
export type ConnectionKind = 'direct' | 'pooled';

type Env = Record<string, string | undefined>;

const LOCAL_VARS: Record<DatabaseName, string> = {
  gateway: 'GATEWAY_DB_URL',
  gateway_test: 'TEST_GATEWAY_DB_URL',
  landing: 'LANDING_DB_URL',
  product_a: 'PRODUCT_A_DB_URL',
};

export function dbSource(env: Env = process.env): DbSource {
  const forced = env['IGW_DB_SOURCE'];
  if (forced === 'neon' || forced === 'local') return forced;
  if (forced) throw new Error(`IGW_DB_SOURCE must be "neon" or "local" (got "${forced}")`);
  return env['DATABASE_URL_UNPOOLED'] || env['DATABASE_URL'] ? 'neon' : 'local';
}

/** Connection URL for one database, or throws with the variable that is missing. */
export function databaseUrl(name: DatabaseName, kind: ConnectionKind = 'direct', env: Env = process.env): string {
  if (dbSource(env) === 'local') {
    const v = LOCAL_VARS[name];
    const url = env[v];
    if (!url) throw new Error(`${v} is not set (IGW_DB_SOURCE=local).`);
    return url;
  }
  const v = kind === 'direct' ? 'DATABASE_URL_UNPOOLED' : 'DATABASE_URL';
  const base = env[v];
  if (!base) throw new Error(`${v} is not set. Run \`neon env pull\` or set IGW_DB_SOURCE=local.`);
  return withDatabase(base, name);
}

/**
 * Same database, different login: apps connect as their own least-privilege
 * LOGIN role (e.g. igw_admin_app), never as the owner in the base URL.
 */
export function withCredentials(url: string, user: string, password: string): string {
  const u = new URL(url);
  u.username = encodeURIComponent(user);
  u.password = encodeURIComponent(password);
  return u.toString();
}

function withDatabase(base: string, name: string): string {
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    throw new Error('Neon database URL is not a valid URL');
  }
  u.pathname = `/${name}`;
  return u.toString();
}

/**
 * node-postgres client config from a URL, closing two gaps in how pg reads
 * Neon-style URLs:
 * - sslmode=require/prefer/verify-ca: pg treats these as verify-full today but
 *   will switch to weaker libpq semantics in pg 9. Pin verify-full so
 *   certificate and host checks can never silently turn off.
 * - channel_binding=require: pg ignores this URL parameter. Turn on
 *   enableChannelBinding (SCRAM-SHA-256-PLUS) so it is actually applied.
 */
export function pgConfig(url: string): ClientConfig {
  const u = new URL(url);
  const params = u.searchParams;
  const sslmode = params.get('sslmode');
  if (sslmode === 'require' || sslmode === 'prefer' || sslmode === 'verify-ca') {
    params.set('sslmode', 'verify-full');
  }
  const channelBinding = params.get('channel_binding');
  params.delete('channel_binding');
  return {
    connectionString: u.toString(),
    enableChannelBinding: channelBinding === 'require',
  };
}
