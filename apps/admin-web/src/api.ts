export type Role = 'admin' | 'viewer';

export interface Me {
  user: { username: string; email: string | null };
  roles: Role[];
  csrf_token: string;
  session: { idle_timeout_minutes: number };
}

/** Current user, or null when not signed in (or the session expired). */
export async function fetchMe(): Promise<Me | null> {
  const res = await fetch('/api/me', { headers: { accept: 'application/json' } });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`Unexpected response ${res.status}`);
  return (await res.json()) as Me;
}

/** Full-page navigation to the IdP; comes back to the current page. */
export function goToLogin(): void {
  const here = window.location.pathname + window.location.search;
  window.location.assign(`/api/auth/login?return_to=${encodeURIComponent(here)}`);
}

/** Ends our session server-side, then the IdP session. */
export async function logout(csrfToken: string): Promise<void> {
  const res = await fetch('/api/auth/logout', { method: 'POST', headers: { 'x-csrf-token': csrfToken } });
  if (res.ok) {
    const { logout_url } = (await res.json()) as { logout_url: string };
    window.location.assign(logout_url);
  } else {
    window.location.assign('/');
  }
}
