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
  /** Raw groups claim. Keycloak omits it entirely for a user in no group. */
  groups: unknown;
}

export function createOidc(cfg: AdminConfig['oidc']): OidcProvider {
  let discovered: Promise<client.Configuration> | undefined;
  const config = () => {
    discovered ??= client
      .discovery(cfg.issuer, cfg.clientId, cfg.clientSecret, undefined, {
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
      });
      const claims = tokens.claims();
      if (!claims) throw new Error('No ID token claims');
      const username = typeof claims['preferred_username'] === 'string' ? claims['preferred_username'] : claims.sub;
      const email = typeof claims['email'] === 'string' ? claims['email'] : undefined;
      return { sub: claims.sub, username, email, groups: claims['groups'] };
    },

    async endSessionUrl(postLogoutRedirectUri) {
      const c = await config();
      return client.buildEndSessionUrl(c, {
        client_id: cfg.clientId,
        post_logout_redirect_uri: postLogoutRedirectUri,
      });
    },
  };
}
