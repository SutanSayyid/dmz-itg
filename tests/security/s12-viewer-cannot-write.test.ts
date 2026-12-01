/**
 * S12 / T9: the server enforces roles on every route; hiding buttons is not
 * the control. Phase 1 has no admin write routes yet, so this registers a
 * test-only admin route through the same requireRole() check that Phase 2
 * routes will use. Phase 2 adds the real "POST create key returns 403" check.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireRole } from '../../apps/admin-api/src/app';
import { ORIGIN, SESSION_COOKIE, signedIn, startAdmin, type AdminHarness } from '../helpers/admin';

describe('S12 viewer cannot perform admin actions', () => {
  let h: AdminHarness;
  beforeAll(async () => {
    h = await startAdmin((app) => {
      app.post('/api/__test__/admin-write', { preHandler: requireRole('admin') }, (_req, reply) => reply.send({ ok: true }));
      app.get('/api/__test__/read', { preHandler: requireRole('viewer') }, (_req, reply) => reply.send({ ok: true }));
    });
  });
  afterAll(async () => {
    await h.close();
  });

  const write = (session: string, csrf: string) =>
    h.app.inject({
      method: 'POST',
      url: '/api/__test__/admin-write',
      cookies: { [SESSION_COOKIE]: session },
      headers: { origin: ORIGIN, 'x-csrf-token': csrf },
    });

  it('roles come from IdP groups', async () => {
    expect((await signedIn(h, 'admin1')).roles).toEqual(['admin']);
    expect((await signedIn(h, 'viewer1')).roles).toEqual(['viewer']);
  });

  it('viewer1 gets 403 on an admin write, even with a valid session and CSRF token', async () => {
    const v = await signedIn(h, 'viewer1');
    const res = await write(v.session, v.csrf);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: { code: 'forbidden' } });
  });

  it('admin1 can do the same write (control)', async () => {
    const a = await signedIn(h, 'admin1');
    expect((await write(a.session, a.csrf)).statusCode).toBe(200);
  });

  it('both can read', async () => {
    for (const user of ['admin1', 'viewer1'] as const) {
      const s = await signedIn(h, user);
      const res = await h.app.inject({ method: 'GET', url: '/api/__test__/read', cookies: { [SESSION_COOKIE]: s.session } });
      expect(res.statusCode, user).toBe(200);
    }
  });
});
