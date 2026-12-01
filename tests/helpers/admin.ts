import { randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import pg from 'pg';
import { ensureAppLoginRole, pgConfig, withCredentials } from '@igw/core';
import { buildApp, type AppDeps } from '../../apps/admin-api/src/app';
import { loadConfig, type AdminConfig } from '../../apps/admin-api/src/config';
import { createOidc } from '../../apps/admin-api/src/oidc';
import { connectMigrated, testDbUrl } from './db';

export const ORIGIN = 'http://localhost:5173';
export const SESSION_COOKIE = 'igw_session';
export const LOGIN_COOKIE = 'igw_login';
export const PASSWORDS = { admin1: 'admin1-test-pw', viewer1: 'viewer1-test-pw', nobody1: 'nobody1-test-pw' } as const;
export type TestUser = keyof typeof PASSWORDS;

/** Test role, separate from igw_admin_app so a test run never changes the dev app's password. */
const TEST_APP_ROLE = 'igw_admin_test';
/** Test login for Explore, a member of igw_explorer only (like igw_explorer_app). */
const TEST_EXPLORER_ROLE = 'igw_explorer_test';

export interface AdminHarness {
  app: FastifyInstance;
  config: AdminConfig;
  /** Owner connection to the test DB, for setup and for checking what the app wrote. */
  owner: pg.Client;
  logs: () => string;
  close: () => Promise<void>;
}

export async function startAdmin(extraRoutes?: AppDeps['extraRoutes']): Promise<AdminHarness> {
  const owner = await connectMigrated();
  const password = randomBytes(24).toString('base64url');
  await ensureAppLoginRole(owner, TEST_APP_ROLE, 'igw_admin', password);

  const config: AdminConfig = {
    ...loadConfig({ ...process.env, ADMIN_ALLOWED_ORIGIN: ORIGIN, ADMIN_API_DB_PASSWORD: password }),
    dbUrl: withCredentials(testDbUrl(), TEST_APP_ROLE, password),
  };
  const pool = new pg.Pool({ ...pgConfig(config.dbUrl), max: 3 });
  const explorerPassword = randomBytes(24).toString('base64url');
  await ensureAppLoginRole(owner, TEST_EXPLORER_ROLE, 'igw_explorer', explorerPassword);
  const explorer = new pg.Pool({
    ...pgConfig(withCredentials(testDbUrl(), TEST_EXPLORER_ROLE, explorerPassword)),
    max: 2,
    statement_timeout: 5000,
    query_timeout: 8000,
  });
  const logStream = new PassThrough();
  let logText = '';
  logStream.on('data', (chunk: Buffer) => (logText += chunk.toString()));

  const app = await buildApp({ config, pool, explorer, oidc: createOidc(config.oidc), logStream, ...(extraRoutes ? { extraRoutes } : {}) });
  return {
    app,
    config,
    owner,
    logs: () => logText,
    close: async () => {
      await app.close();
      await pool.end();
      await explorer.end();
      await owner.end();
    },
  };
}

export function cookieValue(res: LightMyRequestResponse, name: string): string | undefined {
  return res.cookies.find((c) => c.name === name)?.value;
}

const decodeHtml = (s: string) => s.replace(/&amp;/g, '&').replace(/&#x3D;/gi, '=').replace(/&quot;/g, '"');

/**
 * Real sign-in against the local Keycloak, stopping just before our callback:
 * start at /api/auth/login, submit the Keycloak login form, and return the
 * callback URL Keycloak redirected to plus our login cookie.
 */
export async function idpRedirect(h: AdminHarness, user: TestUser, returnTo?: string) {
  const start = await h.app.inject({
    method: 'GET',
    url: returnTo ? `/api/auth/login?return_to=${encodeURIComponent(returnTo)}` : '/api/auth/login',
  });
  if (start.statusCode !== 302) throw new Error(`login start returned ${start.statusCode}`);
  const loginCookie = cookieValue(start, LOGIN_COOKIE)!;

  const page = await fetch(start.headers.location as string, { redirect: 'manual' });
  if (page.status !== 200) throw new Error(`Keycloak login page returned ${page.status}. Is Keycloak running (npm run infra:up)?`);
  const kcCookies = page.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const html = await page.text();
  const form = /<form[^>]*id="kc-form-login"[^>]*>/.exec(html)?.[0];
  const action = form && /action="([^"]+)"/.exec(form)?.[1];
  if (!action) throw new Error('Keycloak login form not found');

  const posted = await fetch(decodeHtml(action), {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: kcCookies, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: user, password: PASSWORDS[user], credentialId: '' }),
  });
  const location = posted.headers.get('location');
  if (posted.status !== 302 || !location) throw new Error(`Keycloak did not redirect back (status ${posted.status})`);
  const cb = new URL(location);
  if (cb.origin + cb.pathname !== `${ORIGIN}/api/auth/callback`) throw new Error(`Unexpected redirect: ${cb.origin}${cb.pathname}`);
  return { loginCookie, callbackPathAndQuery: cb.pathname + cb.search };
}

/** Full sign-in: IdP steps, then our callback. Returns the callback response (session cookie on success). */
export async function login(h: AdminHarness, user: TestUser, returnTo?: string) {
  const { loginCookie, callbackPathAndQuery } = await idpRedirect(h, user, returnTo);
  const callback = await h.app.inject({
    method: 'GET',
    url: callbackPathAndQuery,
    cookies: { [LOGIN_COOKIE]: loginCookie },
  });
  return { callback, callbackPathAndQuery, loginCookie, session: cookieValue(callback, SESSION_COOKIE) };
}

export interface Signed {
  session: string;
  csrf: string;
  roles: string[];
}

/** Call admin-api as a signed-in user, with Origin and CSRF set like the real UI. */
export function call(h: AdminHarness, s: Signed, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, body?: unknown) {
  return h.app.inject({
    method,
    url,
    cookies: { [SESSION_COOKIE]: s.session },
    headers: method === 'GET' ? {} : { origin: ORIGIN, 'x-csrf-token': s.csrf },
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });
}

let counter = 0;
/** Unique product name per test so tests never collide on the unique constraint. */
export const uniqueName = (prefix: string) => `${prefix} ${Date.now().toString(36)}-${(counter++).toString(36)}`;

export async function createProduct(h: AdminHarness, admin: Signed, environment: 'dev' | 'prod' = 'dev') {
  const res = await call(h, admin, 'POST', '/api/products', {
    name: uniqueName('Test product'),
    owner_email: 'owner@example.test',
    environment,
  });
  if (res.statusCode !== 201) throw new Error(`create product: ${res.statusCode} ${res.body}`);
  return res.json<{ id: string; name: string }>();
}

export async function createKey(h: AdminHarness, admin: Signed, productId: string, body: Record<string, unknown> = {}) {
  const res = await call(h, admin, 'POST', `/api/products/${productId}/keys`, body);
  if (res.statusCode !== 201) throw new Error(`create key: ${res.statusCode} ${res.body}`);
  return res.json<{ id: string; key: string; prefix: string; expires_at: string; status: string }>();
}

/** Sign in and return the session cookie and CSRF token. */
export async function signedIn(h: AdminHarness, user: Exclude<TestUser, 'nobody1'>) {
  const { session } = await login(h, user);
  if (!session) throw new Error(`${user} got no session`);
  const me = await h.app.inject({ method: 'GET', url: '/api/me', cookies: { [SESSION_COOKIE]: session } });
  const body = me.json<{ csrf_token: string; roles: string[] }>();
  return { session, csrf: body.csrf_token, roles: body.roles };
}
