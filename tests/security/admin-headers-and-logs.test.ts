/**
 * T7 (admin plane): security headers on every response, generic errors, and
 * no secrets in logs: no session cookie, CSRF token, OIDC code or state.
 * (S19-S21 cover the data API in Phase 3.)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORIGIN, SESSION_COOKIE, idpRedirect, LOGIN_COOKIE, cookieValue, signedIn, startAdmin, type AdminHarness } from '../helpers/admin';

describe('admin-api headers, errors and log redaction', () => {
  let h: AdminHarness;
  beforeAll(async () => {
    h = await startAdmin((app) => {
      app.get('/api/__test__/boom', () => Promise.reject(new Error('db password=hunter2 at /srv/app/secret.ts:42')));
    });
  });
  afterAll(async () => {
    await h.close();
  });

  it('sets CSP, frame-ancestors none, nosniff, no-referrer and no-store', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/health' });
    const csp = String(res.headers['content-security-policy']);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
    // HSTS only when served over https (local is http).
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('server errors are generic with a request_id and no internals', async () => {
    const s = await signedIn(h, 'viewer1');
    const res = await h.app.inject({ method: 'GET', url: '/api/__test__/boom', cookies: { [SESSION_COOKIE]: s.session } });
    expect(res.statusCode).toBe(500);
    const body = res.json<{ error: { code: string; message: string; request_id: string } }>();
    expect(body.error.code).toBe('internal');
    expect(body.error.request_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body).not.toMatch(/hunter2|secret\.ts|at \//);
  });

  it('logs contain no session id, CSRF token, OIDC code or state', async () => {
    const { loginCookie, callbackPathAndQuery } = await idpRedirect(h, 'admin1');
    const params = new URL(callbackPathAndQuery, ORIGIN).searchParams;
    const cb = await h.app.inject({ method: 'GET', url: callbackPathAndQuery, cookies: { [LOGIN_COOKIE]: loginCookie } });
    const session = cookieValue(cb, SESSION_COOKIE)!;
    const me = await h.app.inject({ method: 'GET', url: '/api/me', cookies: { [SESSION_COOKIE]: session } });
    const csrf = me.json<{ csrf_token: string }>().csrf_token;
    await h.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { [SESSION_COOKIE]: session },
      headers: { origin: ORIGIN, 'x-csrf-token': csrf },
    });

    const logs = h.logs();
    expect(logs).toContain('/api/auth/callback'); // the request was logged...
    for (const secret of [session, csrf, loginCookie, params.get('code')!, params.get('state')!]) {
      expect(logs).not.toContain(secret); // ...without any of its secrets
    }
  });
});
