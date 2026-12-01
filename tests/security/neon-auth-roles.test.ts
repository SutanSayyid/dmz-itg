/**
 * T2/T9 for the Neon Auth login (ADR-0010): Neon Auth sends no groups claim,
 * so roles come from email allowlists. Deny by default: only a VERIFIED email
 * on a list gets a role; groups are ignored in this mode; misconfiguration
 * stops admin-api from starting.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/admin-api/src/config';
import { createOidc } from '../../apps/admin-api/src/oidc';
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

describe('token request client authentication', () => {
  // Neon Auth only accepts client_secret_basic ("client registered for client_secret_basic cannot
  // use client_secret_post"). A stand-in issuer records how our code exchange authenticates.
  it('sends the client secret in the Authorization header, never in the form body', async () => {
    let seen: { authorization?: string | undefined; body: string } | undefined;
    const server = createServer((req, res) => {
      const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      if (req.url === '/.well-known/openid-configuration') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` }));
        return;
      }
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        seen = { authorization: req.headers.authorization, body };
        res.statusCode = 400;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'test stops here' }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const port = (server.address() as AddressInfo).port;
      const oidc = createOidc({ issuer: new URL(`http://127.0.0.1:${port}`), clientId: 'client id', clientSecret: 's3cret:+/' });
      const cb = new URL('https://gateway.example.test/api/auth/callback?code=abc&state=st');
      await expect(oidc.finishLogin(cb, { state: 'st', nonce: 'n', codeVerifier: 'v'.repeat(43) })).rejects.toMatchObject({ error: 'invalid_grant' });
      expect(seen?.authorization).toBeDefined();
      expect(new URLSearchParams(seen!.body).has('client_secret')).toBe(false);
      // Decoded header carries the id and secret (form-encoded per RFC 6749 2.3.1).
      const decoded = Buffer.from(seen!.authorization!.replace(/^Basic /, ''), 'base64').toString();
      expect(decodeURIComponent(decoded.split(':')[1]!.replace(/\+/g, ' '))).toBe('s3cret:+/');
    } finally {
      server.close();
    }
  });
});
