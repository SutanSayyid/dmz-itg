/**
 * T2/T9 for the Neon Auth login (ADR-0010): Neon Auth sends no groups claim,
 * so roles come from email allowlists. Deny by default: only a VERIFIED email
 * on a list gets a role; groups are ignored in this mode; misconfiguration
 * stops admin-api from starting.
 */
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/admin-api/src/config';
import { resolveRoles } from '../../apps/admin-api/src/session';

const base = {
  ...process.env,
  ADMIN_API_DB_PASSWORD: 'x'.repeat(30),
  OIDC_ISSUER_URL: 'https://auth.example.test/neondb/auth',
  OIDC_CLIENT_ID: 'client',
  OIDC_CLIENT_SECRET: 'secret',
  ADMIN_ALLOWED_ORIGIN: 'https://gateway.example.test',
};

describe('email-based roles (Neon Auth)', () => {
  const config = loadConfig({
    ...base,
    ROLE_SOURCE: 'emails',
    ROLE_ADMIN_EMAILS: 'Rina.Wijaya@example.com, ops@example.com',
    ROLE_VIEWER_EMAILS: 'auditor@example.com',
  });

  it('a verified listed email gets its role (case-insensitive)', () => {
    expect(resolveRoles({ email: 'rina.wijaya@EXAMPLE.com', emailVerified: true, groups: undefined }, config)).toEqual(['admin']);
    expect(resolveRoles({ email: 'auditor@example.com', emailVerified: true, groups: undefined }, config)).toEqual(['viewer']);
  });

  it('an unverified, unlisted or missing email gets nothing, and groups are ignored', () => {
    expect(resolveRoles({ email: 'ops@example.com', emailVerified: false, groups: undefined }, config)).toEqual([]);
    expect(resolveRoles({ email: 'someone@example.com', emailVerified: true, groups: undefined }, config)).toEqual([]);
    expect(resolveRoles({ email: undefined, emailVerified: true, groups: undefined }, config)).toEqual([]);
    expect(resolveRoles({ email: 'someone@example.com', emailVerified: true, groups: ['igw-admins'] }, config)).toEqual([]);
    expect(resolveRoles({ email: 'ops@example.com.evil.test', emailVerified: true, groups: undefined }, config)).toEqual([]);
  });

  it('refuses to start with ROLE_SOURCE=emails and no admin listed', () => {
    expect(() => loadConfig({ ...base, ROLE_SOURCE: 'emails', ROLE_ADMIN_EMAILS: ' , ' })).toThrow(/ROLE_ADMIN_EMAILS/);
  });

  it('the default stays groups (Keycloak locally)', () => {
    const c = loadConfig({ ...base, ROLE_SOURCE: undefined });
    expect(c.roles.source).toBe('groups');
    expect(resolveRoles({ email: 'ops@example.com', emailVerified: true, groups: ['igw-viewers'] }, c)).toEqual(['viewer']);
  });

  it('sends the OIDC resource only when configured', () => {
    expect(loadConfig({ ...base, OIDC_RESOURCE: 'https://gateway.example.test/api' }).oidc.resource).toBe('https://gateway.example.test/api');
    expect(loadConfig(base).oidc.resource).toBeUndefined();
  });
});
