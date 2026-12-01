/**
 * S13 / T4: state-changing requests need the session's CSRF token AND the
 * admin UI's Origin; the session cookie is SameSite=Strict and HttpOnly.
 * Uses POST /api/auth/logout as the state-changing request: a forged logout
 * must not end the session.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORIGIN, SESSION_COOKIE, login, signedIn, startAdmin, type AdminHarness } from '../helpers/admin';

describe('S13 CSRF protection', () => {
  let h: AdminHarness;
  beforeAll(async () => {
    h = await startAdmin();
  });
  afterAll(async () => {
    await h.close();
  });

  const logout = (session: string, headers: Record<string, string>) =>
    h.app.inject({ method: 'POST', url: '/api/auth/logout', cookies: { [SESSION_COOKIE]: session }, headers });
  const stillSignedIn = async (session: string) =>
    (await h.app.inject({ method: 'GET', url: '/api/me', cookies: { [SESSION_COOKIE]: session } })).statusCode === 200;

  it('session cookie is HttpOnly, SameSite=Strict, Path=/', async () => {
    const { callback } = await login(h, 'admin1');
    const c = callback.cookies.find((x) => x.name === SESSION_COOKIE)!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe('Strict');
    expect(c.path).toBe('/');
  });

  it('refuses a missing CSRF token', async () => {
    const s = await signedIn(h, 'admin1');
    const res = await logout(s.session, { origin: ORIGIN });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: { code: 'csrf' } });
    expect(await stillSignedIn(s.session)).toBe(true);
  });

  it('refuses a wrong CSRF token, including another session\'s token', async () => {
    const s = await signedIn(h, 'admin1');
    const other = await signedIn(h, 'viewer1');
    for (const token of ['x'.repeat(43), other.csrf]) {
      expect((await logout(s.session, { origin: ORIGIN, 'x-csrf-token': token })).statusCode).toBe(403);
    }
    expect(await stillSignedIn(s.session)).toBe(true);
  });

  it('refuses a correct token from a foreign or missing Origin', async () => {
    const s = await signedIn(h, 'admin1');
    for (const headers of [
      { origin: 'https://evil.example', 'x-csrf-token': s.csrf },
      { origin: 'http://localhost:5174', 'x-csrf-token': s.csrf },
      { 'x-csrf-token': s.csrf },
    ]) {
      expect((await logout(s.session, headers)).statusCode).toBe(403);
    }
    expect(await stillSignedIn(s.session)).toBe(true);
  });

  it('accepts the correct token and Origin (control)', async () => {
    const s = await signedIn(h, 'admin1');
    const res = await logout(s.session, { origin: ORIGIN, 'x-csrf-token': s.csrf });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ logout_url: string }>().logout_url).toContain('/protocol/openid-connect/logout');
  });
});
