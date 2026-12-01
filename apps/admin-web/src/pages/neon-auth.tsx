import { createAuthClient } from '@neon/auth';
import { useEffect, useState } from 'react';
import { Centered } from '@/components/shell';
import { Button } from '@/components/ui/button';

/**
 * Sign-in and consent pages for Neon Auth acting as our OIDC provider
 * (ADR-0010). Neon Auth redirects here with a signed authorization query;
 * @neon/auth forwards it, and `oauth2.continue` sends the browser back to the
 * provider, which then redirects to admin-api's /api/auth/callback.
 * Sign-in is GitHub or Google only: no password form is built here (ORG_STANDARDS).
 */

const AUTH_URL = import.meta.env.VITE_NEON_AUTH_URL;
const auth = AUTH_URL ? createAuthClient(AUTH_URL) : null;

/**
 * @neon/auth 0.8.2 registers the OAuth-provider client plugin at runtime
 * (oauthProviderClient in adapter-core), but its default client type does not
 * expose it. This is the part of that plugin we call.
 */
interface OAuth2Client {
  continue(body: { selected: boolean }): Promise<{ error: unknown }>;
  publicClient(opts: { query: { client_id: string } }): Promise<{ data: { client_name?: string } | null }>;
  consent(body: { accept: boolean }): Promise<unknown>;
}
const oauth2 = auth ? (auth as unknown as { oauth2: OAuth2Client }).oauth2 : null;

type Provider = 'github' | 'google';

export function NeonSignInPage() {
  const [status, setStatus] = useState<'checking' | 'ready' | 'continuing' | 'expired' | 'error'>('checking');

  useEffect(() => {
    if (!auth) return;
    // On every load, including the return from GitHub/Google: resume the authorization if signed in.
    void auth.getSession().then(async ({ data }) => {
      if (!data?.user) return setStatus('ready');
      setStatus('continuing');
      const { error } = await oauth2!.continue({ selected: true });
      if (error) setStatus('expired');
    }, () => setStatus('error'));
  }, []);

  if (!auth) return <Centered title="Sign-in is not configured">VITE_NEON_AUTH_URL is not set for this build.</Centered>;
  if (status === 'expired') {
    return (
      <Centered title="This sign-in link expired">
        <a className="text-ink underline" href="/">Start again</a>
      </Centered>
    );
  }
  if (status === 'error') return <Centered title="Sign-in is not responding">Try again in a moment.</Centered>;
  if (status !== 'ready') return <Centered title="Signing you in" />;

  const signIn = (provider: Provider) => {
    setStatus('continuing');
    void auth.signIn.social({ provider, callbackURL: window.location.href }).then(({ error }) => {
      if (error) setStatus('error');
    });
  };

  return (
    <Centered title="Sign in to Integration Gateway">
      <p>Use your work account. Access is limited to people the gateway owner has listed.</p>
      <div className="grid gap-3 pt-2">
        <Button onClick={() => signIn('github')}>Continue with GitHub</Button>
        <Button onClick={() => signIn('google')}>Continue with Google</Button>
      </div>
    </Centered>
  );
}

export function NeonConsentPage() {
  const params = new URLSearchParams(window.location.search);
  const [client, setClient] = useState<{ client_name?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!auth) return;
    const clientId = new URLSearchParams(window.location.search).get('client_id') ?? '';
    void oauth2!.publicClient({ query: { client_id: clientId } }).then(({ data }) => setClient(data));
  }, []);

  if (!auth) return <Centered title="Sign-in is not configured" />;
  const answer = (accept: boolean) => {
    setBusy(true);
    void oauth2!.consent({ accept });
  };
  return (
    <Centered title="Allow access">
      <p>
        <span className="font-medium text-ink">{client?.client_name ?? 'Integration Gateway'}</span> asks to confirm who you are
        (scopes: <span className="font-mono">{params.get('scope') ?? 'openid'}</span>).
      </p>
      <div className="flex gap-3 pt-2">
        <Button variant="advance" disabled={busy} onClick={() => answer(true)}>
          Allow
        </Button>
        <Button disabled={busy} onClick={() => answer(false)}>
          Deny
        </Button>
      </div>
    </Centered>
  );
}
