/**
 * S11 / T2, T9: a user who signs in successfully at the IdP but is in neither
 * igw-admins nor igw-viewers gets "No access": no session, no admin-api access,
 * and the refusal is audited.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mapRoles } from '../../apps/admin-api/src/session';
import { SESSION_COOKIE, cookieValue, login, startAdmin, type AdminHarness } from '../helpers/admin';

describe('S11 nobody1 (no group) has no access', () => {
  let h: AdminHarness;
  let startedAt: Date;
  beforeAll(async () => {
    h = await startAdmin();
    // DB clock, so the comparisons below do not depend on host/DB clock skew.
    startedAt = (await h.owner.query<{ now: Date }>('SELECT now()')).rows[0]!.now;
  });
  afterAll(async () => {
    await h.close();
  });

  it('is sent to /no-access and gets no session cookie', async () => {
    const { callback } = await login(h, 'nobody1');
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe('/no-access');
    expect(cookieValue(callback, SESSION_COOKIE)).toBeUndefined();
  });

  it('creates no session row and writes an auth.login_denied audit event', async () => {
    const { rows: sessions } = await h.owner.query(
      `SELECT 1 FROM admin_sessions WHERE username = 'nobody1' AND created_at >= $1`,
      [startedAt],
    );
    expect(sessions).toHaveLength(0);
    const { rows } = await h.owner.query<{ action: string }>(
      `SELECT action FROM audit_events WHERE actor_id = 'nobody1' AND at >= $1 ORDER BY id`,
      [startedAt],
    );
    expect(rows.map((r) => r.action)).toEqual(['auth.login_denied']);
  });

  it('cannot call admin-api routes', async () => {
    for (const [method, url] of [
      ['GET', '/api/me'],
      ['POST', '/api/auth/logout'],
      ['GET', '/api/products'],
    ] as const) {
      const res = await h.app.inject({ method, url });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it('role mapping denies by default: missing, malformed or unrelated groups give no roles', () => {
    const names = { admin: 'igw-admins', viewer: 'igw-viewers' };
    expect(mapRoles(undefined, names)).toEqual([]); // what Keycloak sends for nobody1
    expect(mapRoles('igw-admins', names)).toEqual([]); // a string, not a list
    expect(mapRoles([{ name: 'igw-admins' }], names)).toEqual([]);
    expect(mapRoles(['igw-admins-old', 'IGW-ADMINS', 'other'], names)).toEqual([]);
    expect(mapRoles(['igw-viewers'], names)).toEqual(['viewer']);
    expect(mapRoles(['igw-admins', 'igw-viewers'], names)).toEqual(['admin', 'viewer']);
  });
});
