const dateFmt = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

/** 04 Dec 2026 */
export const fmtDate = (iso: string | null | undefined) => (iso ? dateFmt.format(new Date(iso)) : '—');
/** 04 Dec 2026, 09:12 */
export const fmtDateTime = (iso: string | null | undefined) =>
  iso ? `${dateFmt.format(new Date(iso))}, ${timeFmt.format(new Date(iso))}` : '—';

/** Whole days from now (negative = past). */
export const daysFromNow = (iso: string) => (new Date(iso).getTime() - Date.now()) / 86_400_000;

/** "in 12 days", "in 5 hours", "3 days ago" */
export function relative(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const ms = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(ms);
  const unit = abs >= 86_400_000 ? ['day', 86_400_000] : abs >= 3_600_000 ? ['hour', 3_600_000] : ['minute', 60_000];
  const n = Math.max(1, Math.round(abs / (unit[1] as number)));
  const word = `${n} ${unit[0] as string}${n === 1 ? '' : 's'}`;
  return ms >= 0 ? `in ${word}` : `${word} ago`;
}

/** igw_dev_AbC123xYz789 -> igw_dev_AbC1…z789 for tight spaces. */
export const shortPrefix = (prefix: string) => prefix.replace(/^(igw_(?:dev|prod)_\w{4})\w{4}(\w{4})$/, '$1…$2');

const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);

/** A sentence for an audit row, e.g. "revoked igw_dev_AbC1…z789". */
export function describeAction(action: string, details: Record<string, unknown>): string {
  const prefix = typeof details['prefix'] === 'string' ? details['prefix'] : undefined;
  switch (action) {
    case 'product.create':
      return `registered ${str(details['name'], 'a product')}`;
    case 'product.update': {
      const changed = (details['changed'] as Record<string, { after?: unknown }> | undefined) ?? {};
      if ('disabled' in changed) return changed['disabled']?.after === true ? 'disabled the product' : 're-enabled the product';
      const names: Record<string, string> = { rate_limit_per_min: 'rate limit', owner_email: 'owner', description: 'description' };
      return `changed the ${Object.keys(changed).map((k) => names[k] ?? k).join(', ') || 'product details'}`;
    }
    case 'key.create':
      return `issued ${prefix ?? 'a key'}`;
    case 'key.rotate':
      return `rotated ${str(details['old_prefix'], 'a key')} to ${str(details['new_prefix'], 'a new key')}`;
    case 'key.revoke':
      return `revoked ${prefix ?? 'a key'}`;
    case 'scope.update': {
      const added = (details['added'] as string[] | undefined) ?? [];
      const removed = (details['removed'] as string[] | undefined) ?? [];
      const strip = (s: string) => s.replace('read:dataset.', '');
      return [added.length ? `granted ${added.map(strip).join(', ')}` : '', removed.length ? `removed ${removed.map(strip).join(', ')}` : '']
        .filter(Boolean)
        .join(' and ');
    }
    case 'connector.create':
      return 'set up the data pull';
    case 'connector.update':
      return details['password_changed'] ? 'changed the data pull and its password' : 'changed the data pull';
    case 'connector.run_requested':
      return 'started a data pull (Run now)';
    case 'connector.run':
      return details['status'] === 'succeeded'
        ? `pulled ${Number(details['rows'] ?? 0).toLocaleString('en-US')} rows into landing`
        : `data pull failed: ${str(details['error'], 'see run history')}`;
    case 'api.request': {
      const status = Number(details['status']);
      const ds = str(details['endpoint'], '').includes(':name') ? 'a dataset' : 'the dataset list';
      return status === 200 ? `read ${ds} (${Number(details['rows'] ?? 0)} rows)` : `was refused reading ${ds} (${status})`;
    }
    case 'auth.login':
      return 'signed in';
    case 'auth.logout':
      return 'signed out';
    case 'auth.login_denied':
      return 'was refused sign-in (no gateway group)';
    case 'auth.login_failed':
      return 'sign-in failed';
    default:
      return action;
  }
}

/** Who did something, for people: older records hold an opaque account id instead of a name. */
export const who = (by: string | null | undefined): string =>
  !by ? 'unknown' : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(by) ? 'an admin' : by;
