/**
 * S10 / T2: logged-out users are sent to the IdP, using Authorization Code +
 * PKCE (S256) with state and nonce. The login flow cannot be tampered with or
 * replayed, and cannot be used as an open redirect.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sanitizeReturnTo } from '../../apps/admin-api/src/app';
import { LOGIN_COOKIE, SESSION_COOKIE, cookieValue, idpRedirect, login, startAdmin, type AdminHarness } from '../helpers/admin';

describe('S10 logged-out access goes to the IdP', () => {
  let h: AdminHarness;
  beforeAll(async () => {
    h = await startAdmin();
  });
  afterAll(async () => {
    await h.close();
  });

  it('GET /api/me without a session is 401 with a uniform error', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/me' });
    expect(res.statusCode).toBe(401);
    const body = res.json<{ error: { code: string; request_id: string } }>();
    expect(body.error.code).toBe('unauthenticated');
    expect(body.error.request_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('unknown routes are 401 too when logged out (no route discovery)', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/products' });
    expect(res.statusCode).toBe(401);
  });

  it('login redirects to the IdP with PKCE S256, state and nonce, and an exact redirect_uri', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/auth/login' });
    expect(res.statusCode).toBe(302);
    const to = new URL(res.headers.location as string);
    expect(`${to.origin}${to.pathname}`).toBe(`${h.config.oidc.issuer.href}/protocol/openid-connect/auth`);
    expect(to.searchParams.get('response_type')).toBe('code');
    expect(to.searchParams.get('code_challenge_method')).toBe('S256');
    expect(to.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(to.searchParams.get('state')).toBeTruthy();
    expect(to.searchParams.get('nonce')).toBeTruthy();
    expect(to.searchParams.get('redirect_uri')).toBe('http://localhost:5173/api/auth/callback');

    const c = res.cookies.find((x) => x.name === LOGIN_COOKIE)!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Lax');
    expect(c.path).toBe('/api/auth');
  });

  it('a callback with a tampered state is refused and creates no session', async () => {
    const { loginCookie, callbackPathAndQuery } = await idpRedirect(h, 'admin1');
    expect(callbackPathAndQuery).toMatch(/[?&]state=/);
    const tampered = callbackPathAndQuery.replace(/state=[^&]+/, 'state=tampered');
    const res = await h.app.inject({ method: 'GET', url: tampered, cookies: { [LOGIN_COOKIE]: loginCookie } });
    expect(res.statusCode).toBe(400);
    expect(cookieValue(res, SESSION_COOKIE)).toBeUndefined();
  });

  it('a callback without the login cookie is refused (and the same callback works with it)', async () => {
    const { loginCookie, callbackPathAndQuery } = await idpRedirect(h, 'admin1');
    const without = await h.app.inject({ method: 'GET', url: callbackPathAndQuery });
    expect(without.statusCode).toBe(400);
    expect(cookieValue(without, SESSION_COOKIE)).toBeUndefined();

    // Control: proves the 400 above was caused by the missing cookie, not a broken flow.
    const withCookie = await h.app.inject({
      method: 'GET',
      url: callbackPathAndQuery,
      cookies: { [LOGIN_COOKIE]: loginCookie },
    });
    expect(withCookie.statusCode).toBe(200);
    expect(cookieValue(withCookie, SESSION_COOKIE)).toBeTruthy();
  });

  it('a login cookie from one flow cannot complete another flow', async () => {
    const a = await idpRedirect(h, 'admin1');
    const b = await idpRedirect(h, 'viewer1');
    const res = await h.app.inject({ method: 'GET', url: b.callbackPathAndQuery, cookies: { [LOGIN_COOKIE]: a.loginCookie } });
    expect(res.statusCode).toBe(400);
    expect(cookieValue(res, SESSION_COOKIE)).toBeUndefined();
  });

  it('a successful callback cannot be replayed', async () => {
    const first = await login(h, 'admin1');
    expect(first.session).toBeTruthy();
    const replay = await h.app.inject({
      method: 'GET',
      url: first.callbackPathAndQuery,
      cookies: { [LOGIN_COOKIE]: first.loginCookie },
    });
    expect(replay.statusCode).toBe(400);
    expect(cookieValue(replay, SESSION_COOKIE)).toBeUndefined();
  });

  it('return_to is limited to same-site paths (no open redirect)', () => {
    expect(sanitizeReturnTo('/products?id=1')).toBe('/products?id=1');
    for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '', 42, '/a b']) {
      expect(sanitizeReturnTo(bad)).toBe('/');
    }
  });

  it('after login the browser is sent on to the requested page via a same-origin refresh', async () => {
    const { callback } = await login(h, 'viewer1', '/audit');
    expect(callback.statusCode).toBe(200);
    expect(callback.body).toContain('content="0;url=/audit"');
  });
});
