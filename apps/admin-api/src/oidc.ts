import * as client from 'openid-client';
import type { AdminConfig } from './config';

/** What admin-api needs from the identity provider (ADR-0003). Swappable in tests. */
export interface OidcProvider {
  startLogin(redirectUri: string): Promise<{ url: URL; state: string; nonce: string; codeVerifier: string }>;
  finishLogin(currentUrl: URL, checks: { state: string; nonce: string; codeVerifier: string }): Promise<IdClaims>;
  endSessionUrl(postLogoutRedirectUri: string): Promise<URL>;
}

export interface IdClaims {
  sub: string;
  username: string;
  email: string | undefined;
  /** Only a verified email may grant a role when roles come from email lists. */
  emailVerified: boolean;
  /** Raw groups claim. Keycloak omits it entirely for a user in no group. */
  groups: unknown;
  /**
   * Where the email facts came from, for the audit of a refused login: claim
   * NAMES and value TYPES only, never values.
   */
  diag: { idTokenClaims: string[]; emailVerifiedType: string; userinfo: 'not needed' | 'used' | `failed: ${string}` };
}

/** OIDC says boolean; some providers send the string "true". Anything else is not verified. */
export const isVerified = (v: unknown) => v === true || v === 'true';

export function createOidc(cfg: AdminConfig['oidc']): OidcProvider {
  let discovered: Promise<client.Configuration> | undefined;
  const config = () => {
    discovered ??= client
      // client_secret_basic (secret in the Authorization header): the OIDC default, and the only
      // method Neon Auth accepts for its clients. openid-client would otherwise send client_secret_post.
      .discovery(cfg.issuer, cfg.clientId, cfg.clientSecret, client.ClientSecretBasic(cfg.clientSecret), {
        // Plain http is only ever allowed for a localhost issuer (checked in loadConfig).
        execute: cfg.issuer.protocol === 'http:' ? [client.allowInsecureRequests] : [],
        timeout: 10,
      })
      .catch((err: unknown) => {
        discovered = undefined; // retry discovery on the next request
        throw err;
      });
    return discovered;
  };

  return {
    async startLogin(redirectUri) {
      const c = await config();
      const codeVerifier = client.randomPKCECodeVerifier();
      const state = client.randomState();
      const nonce = client.randomNonce();
      const url = client.buildAuthorizationUrl(c, {
        redirect_uri: redirectUri,
        scope: 'openid profile email',
        response_type: 'code',
        code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
        code_challenge_method: 'S256',
        state,
        nonce,
        ...(cfg.resource ? { resource: cfg.resource } : {}),
      });
      return { url, state, nonce, codeVerifier };
    },

    async finishLogin(currentUrl, checks) {
      const c = await config();
      const tokens = await client.authorizationCodeGrant(c, currentUrl, {
        pkceCodeVerifier: checks.codeVerifier,
        expectedState: checks.state,
        expectedNonce: checks.nonce,
        idTokenExpected: true,
      }, cfg.resource ? { resource: cfg.resource } : undefined);
      const claims = tokens.claims();
      if (!claims) throw new Error('No ID token claims');
      let email: unknown = claims['email'];
      let verified: unknown = claims['email_verified'];
      let userinfo: IdClaims['diag']['userinfo'] = 'not needed';
      // OIDC Core 5.4: email claims may come only from the UserInfo endpoint, not the ID token.
      // fetchUserInfo checks that UserInfo's subject equals the ID token's.
      if (typeof email !== 'string' || verified === undefined) {
        try {
          const info = await client.fetchUserInfo(c, tokens.access_token, claims.sub);
          if (typeof email !== 'string') email = info.email;
          if (verified === undefined) verified = info.email_verified;
          userinfo = 'used';
        } catch (err) {
          userinfo = `failed: ${err instanceof Error ? err.name : 'unknown'}`;
        }
      }
      // A readable name for "by …" and the audit log: the IdP's username, else the email, else the opaque subject.
      const username =
        typeof claims['preferred_username'] === 'string' ? claims['preferred_username'] : typeof email === 'string' ? email : claims.sub;
      return {
        sub: claims.sub,
        username,
        email: typeof email === 'string' ? email : undefined,
        emailVerified: isVerified(verified),
        groups: claims['groups'],
        diag: {
          idTokenClaims: Object.keys(claims).filter((k) => /^[a-z_]{1,40}$/.test(k)).sort(),
          emailVerifiedType: typeof verified,
          userinfo,
        },
      };
    },

    async endSessionUrl(postLogoutRedirectUri) {
      const c = await config();
      // Not every IdP offers RP-initiated logout; then only our session ends.
      if (!c.serverMetadata().end_session_endpoint) return new URL(postLogoutRedirectUri);
      return client.buildEndSessionUrl(c, {
        client_id: cfg.clientId,
        post_logout_redirect_uri: postLogoutRedirectUri,
      });
    },
  };
}
