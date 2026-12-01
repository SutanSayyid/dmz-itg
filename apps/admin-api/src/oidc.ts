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
}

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
      const username = typeof claims['preferred_username'] === 'string' ? claims['preferred_username'] : claims.sub;
      const email = typeof claims['email'] === 'string' ? claims['email'] : undefined;
      return { sub: claims.sub, username, email, emailVerified: claims['email_verified'] === true, groups: claims['groups'] };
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
