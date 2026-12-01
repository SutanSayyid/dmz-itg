/**
 * S14 / T2: sessions end after 30 minutes idle, at their absolute maximum,
 * and immediately on logout (server-side: the old cookie stops working).
 * Session ids are stored hashed, so a DB leak cannot be replayed as a cookie.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORIGIN, SESSION_COOKIE, signedIn, startAdmin, type AdminHarness } from '../helpers/admin';

describe('S14 session expiry and logout', () => {
  let h: AdminHarness;
  beforeAll(async () => {
    h = await startAdmin();
  });
  afterAll(async () => {
    await h.close();
  });

  const me = (session: string) => h.app.inject({ method: 'GET', url: '/api/me', cookies: { [SESSION_COOKIE]: session } });
  const hash = (v: string) => createHash('sha256').update(v).digest();

  it('idle timeout is 30 minutes by default', async () => {
    const s = await signedIn(h, 'admin1');
    expect((await me(s.session)).json()).toMatchObject({ session: { idle_timeout_minutes: 30 } });
  });

  it('a session idle for 29 minutes still works', async () => {
    const s = await signedIn(h, 'admin1');
    await h.owner.query(`UPDATE admin_sessions SET last_seen_at = now() - interval '29 minutes' WHERE id_hash = $1`, [hash(s.session)]);
    expect((await me(s.session)).statusCode).toBe(200);
  });

  it('a session idle for 31 minutes is refused and deleted', async () => {
    const s = await signedIn(h, 'admin1');
    await h.owner.query(`UPDATE admin_sessions SET last_seen_at = now() - interval '31 minutes' WHERE id_hash = $1`, [hash(s.session)]);
    expect((await me(s.session)).statusCode).toBe(401);
    const { rowCount } = await h.owner.query('SELECT 1 FROM admin_sessions WHERE id_hash = $1', [hash(s.session)]);
    expect(rowCount).toBe(0);
  });

  it('activity keeps a session alive (last_seen_at moves forward)', async () => {
    const s = await signedIn(h, 'admin1');
    await h.owner.query(`UPDATE admin_sessions SET last_seen_at = now() - interval '10 minutes' WHERE id_hash = $1`, [hash(s.session)]);
    await me(s.session);
    const { rows } = await h.owner.query<{ fresh: boolean }>(
      `SELECT last_seen_at > now() - interval '1 minute' AS fresh FROM admin_sessions WHERE id_hash = $1`,
      [hash(s.session)],
    );
    expect(rows[0]?.fresh).toBe(true);
  });

  it('a session past its absolute expiry is refused even if active', async () => {
    const s = await signedIn(h, 'admin1');
    await h.owner.query(
      `UPDATE admin_sessions SET created_at = now() - interval '9 hours', expires_at = now() - interval '1 second' WHERE id_hash = $1`,
      [hash(s.session)],
    );
    expect((await me(s.session)).statusCode).toBe(401);
  });

  it('after logout the old cookie no longer works', async () => {
    const s = await signedIn(h, 'admin1');
    const out = await h.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { [SESSION_COOKIE]: s.session },
      headers: { origin: ORIGIN, 'x-csrf-token': s.csrf },
    });
    expect(out.statusCode).toBe(200);
    expect((await me(s.session)).statusCode).toBe(401);
    const { rows } = await h.owner.query<{ action: string }>(
      `SELECT action FROM audit_events WHERE actor_id = 'admin1' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0]?.action).toBe('auth.logout');
  });

  it('the database stores only a hash of the session id', async () => {
    const s = await signedIn(h, 'viewer1');
    const { rows } = await h.owner.query<{ hit: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM admin_sessions WHERE id_hash = $1) AS hit`,
      [hash(s.session)],
    );
    expect(rows[0]?.hit).toBe(true);
    const { rows: plain } = await h.owner.query(
      `SELECT 1 FROM admin_sessions s WHERE position($1 in s::text) > 0 OR id_hash = convert_to($1, 'UTF8')`,
      [s.session],
    );
    expect(plain).toHaveLength(0);
  });
});
