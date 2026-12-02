/**
 * Push configuration to the Vercel project's environment variables through the
 * Vercel API, without printing any value. Usage:
 *   VERCEL_PROJECT=dmz-itg VERCEL_TEAM_ID=team_... tsx scripts/vercel-env.ts
 * Values come from .env.cloud (cloud-only secrets and settings) and, for the
 * names listed in FROM_DOT_ENV, from .env (Neon URLs and DB passwords).
 * Needs network access to api.vercel.com with a token (sent by the session
 * proxy, or VERCEL_TOKEN).
 */
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const project = process.env['VERCEL_PROJECT'];
const team = process.env['VERCEL_TEAM_ID'];
if (!project || !team) throw new Error('Set VERCEL_PROJECT and VERCEL_TEAM_ID');

const read = (f: string) => (existsSync(f) ? parseEnv(readFileSync(f, 'utf8')) : {});
const dotEnv = read('.env');
const cloud = read('.env.cloud');

const FROM_DOT_ENV = [
  'DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  'ADMIN_API_DB_PASSWORD',
  'DATA_API_DB_PASSWORD',
  'PULLER_DB_PASSWORD',
  'EXPLORER_DB_PASSWORD',
  'QUERY_DB_PASSWORD',
];
// Who is an admin/viewer is set by a person in the Vercel dashboard. Never overwrite it
// from a file unless asked: `--with-role-lists`.
const ROLE_LISTS = ['ROLE_ADMIN_EMAILS', 'ROLE_VIEWER_EMAILS'];
const withRoleLists = process.argv.includes('--with-role-lists');

const values: Record<string, string> = {};
for (const k of FROM_DOT_ENV) if (dotEnv[k]) values[k] = dotEnv[k];
for (const [k, v] of Object.entries(cloud)) {
  if (v === undefined || v === '') continue;
  if (ROLE_LISTS.includes(k) && !withRoleLists) continue;
  values[k] = v;
}

const token = process.env['VERCEL_TOKEN'];
const headers = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
const body = Object.entries(values).map(([key, value]) => ({
  key,
  value,
  type: key.startsWith('VITE_') || ['TRUST_PROXY', 'ROLE_SOURCE', 'ADMIN_ALLOWED_ORIGIN', 'OIDC_RESOURCE', 'OIDC_ISSUER_URL'].includes(key) ? 'plain' : 'sensitive',
  target: ['production', 'preview'],
}));
const res = await fetch(`https://api.vercel.com/v10/projects/${encodeURIComponent(project)}/env?upsert=true&teamId=${encodeURIComponent(team)}`, {
  method: 'POST',
  headers,
  body: JSON.stringify(body),
});
const out = (await res.json()) as { failed?: { error: { key?: string; message: string } }[]; error?: { message: string } };
if (!res.ok) throw new Error(`Vercel API ${res.status}: ${out.error?.message ?? 'error'}`);
console.log(`Set ${body.length} variables (values not shown): ${body.map((b) => b.key).sort().join(', ')}`);
if (out.failed?.length) console.log(`Failed: ${out.failed.map((f) => `${f.error.key ?? '?'} (${f.error.message})`).join('; ')}`);
