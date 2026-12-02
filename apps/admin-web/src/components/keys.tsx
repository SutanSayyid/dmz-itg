import type { ApiKeyMeta, Environment, NewApiKey } from '@igw/core/schemas';
import { Check, Copy, KeyRound, RotateCw, ShieldAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ApiError } from '@/lib/api';
import { useApp } from '@/lib/app-context';
import { fmtDate, fmtDateTime, relative } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from './ui/dialog';
import { Checkbox, Field, Input, Label, Segmented, Textarea } from './ui/form';
import { ErrorNote, PrefixChip } from './gateway';

const D = 86_400_000;

// ---------------------------------------------------------------------------
// Moment 1: the key tag. The full key exists in the browser only while this is open.
// ---------------------------------------------------------------------------

function KeyTag({ apiKey, env }: { apiKey: NewApiKey; env: Environment }) {
  const [copied, setCopied] = useState(false);
  const secret = apiKey.key.slice(apiKey.prefix.length);
  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-md border border-line border-t-[3px] p-4 pl-12',
        env === 'prod' ? 'border-t-sales' : 'border-t-commit',
      )}
      style={{
        background:
          env === 'prod'
            ? 'linear-gradient(135deg, color-mix(in oklab, var(--sales) 7%, var(--card)), var(--card) 55%)'
            : 'linear-gradient(135deg, color-mix(in oklab, var(--commit) 7%, var(--card)), var(--card) 55%)',
      }}
    >
      {/* The punched hole of a key tag. */}
      <span aria-hidden="true" className="absolute top-1/2 left-4 size-4 -translate-y-1/2 rounded-full border border-muted/50 bg-page shadow-[inset_0_1px_2px_rgb(0_0_0/0.12)]" />
      <p className="label-caps">{env === 'prod' ? 'Production key' : 'Development key'}</p>
      <p className="mt-2 font-mono text-[14px] leading-6 break-all text-ink select-all" data-testid="full-key">
        <span className="font-medium">{apiKey.prefix}</span>
        <span className="text-ink/80">{secret}</span>
      </p>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="font-mono text-[12px] text-muted">Expires {fmtDate(apiKey.expires_at)}</p>
        <Button
          size="sm"
          onClick={() => {
            void navigator.clipboard.writeText(apiKey.key).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            });
          }}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy key'}
        </Button>
      </div>
    </div>
  );
}

/**
 * Show-once modal (DESIGN 3): cannot be dismissed until the admin confirms the
 * key is stored. Closing drops the key from state for good.
 */
export function ShowOnceDialog({ apiKey, env, onDone }: { apiKey: NewApiKey | null; env: Environment; onDone: () => void }) {
  const [stored, setStored] = useState(false);
  const close = () => {
    setStored(false);
    onDone();
  };
  return (
    <Dialog open={apiKey !== null} onOpenChange={(o) => !o && stored && close()}>
      <DialogContent
        hideClose
        onEscapeKeyDown={(e) => !stored && e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
        className="max-w-xl"
      >
        <DialogHeader
          title="Copy this key now"
          description="You will not see it again. The gateway keeps only a fingerprint of it, so nobody can show it to you later."
        />
        {apiKey && <KeyTag apiKey={apiKey} env={env} />}
        <div className="flex items-start gap-2 rounded-sm border border-amber/30 bg-amber/5 px-3 py-2 text-[13px] text-ink">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber" />
          <span>Store it in the product's secret store. Never paste it into chat, tickets or code.</span>
        </div>
        <div className="flex items-center gap-2">
          <Checkbox id="stored" checked={stored} onCheckedChange={(v) => setStored(v === true)} />
          <Label htmlFor="stored">I have stored this key safely</Label>
        </div>
        <DialogFooter>
          <Button variant="advance" disabled={!stored} onClick={close}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const EXPIRY = [30, 60, 90] as const;
type Expiry = (typeof EXPIRY)[number];

export function GenerateKeyDialog({
  productId,
  open,
  onOpenChange,
  onCreated,
}: {
  productId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated: (k: NewApiKey) => void;
}) {
  const { api } = useApp();
  const [label, setLabel] = useState('');
  const [days, setDays] = useState<Expiry>(90);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader title="Generate API key" description="The product calls the data API with this key. You can hold at most two active keys per product." />
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            api.createKey(productId, { label: label.trim(), expires_in_days: days }).then(
              (k) => {
                setLabel('');
                setDays(90);
                onOpenChange(false);
                onCreated(k);
              },
              setError,
            ).finally(() => setBusy(false));
          }}
        >
          <Field label="Label" htmlFor="key-label" hint="Where the key will live, e.g. production app">
            <Input id="key-label" value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <div className="grid gap-2">
            <Label>Expires after</Label>
            <Segmented label="Expires after" value={days} onChange={setDays} options={EXPIRY.map((d) => ({ value: d, label: `${d} days` }))} />
          </div>
          {error !== null && <ErrorNote error={error} />}
          <DialogFooter>
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="advance" disabled={busy}>
              <KeyRound />
              Generate key
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const GRACE = [
  { value: 1, label: '1 h' },
  { value: 24, label: '24 h' },
  { value: 72, label: '3 d' },
  { value: 168, label: '7 d' },
];

export function RotateKeyDialog({
  apiKey,
  onOpenChange,
  onRotated,
}: {
  apiKey: ApiKeyMeta | null;
  onOpenChange: (o: boolean) => void;
  onRotated: (k: NewApiKey) => void;
}) {
  const { api } = useApp();
  const [grace, setGrace] = useState(24);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog open={apiKey !== null} onOpenChange={(o) => { if (!o) setError(null); onOpenChange(o); }}>
      <DialogContent>
        <DialogHeader
          title="Rotate key"
          description="A new key is issued now. The old key keeps working for the grace period, so the product can switch without downtime."
        />
        {apiKey && (
          <div className="grid gap-4">
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
              Replacing <PrefixChip prefix={apiKey.prefix} />
            </div>
            <div className="grid gap-2">
              <Label>Old key stops working after</Label>
              <Segmented label="Grace period" value={grace} onChange={setGrace} options={GRACE} />
              <p className="text-[12px] text-muted">
                Never later than its own expiry, {fmtDateTime(apiKey.expires_at)}.
              </p>
            </div>
            {error !== null && <ErrorNote error={error} />}
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button
                variant="advance"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  setError(null);
                  api.rotateKey(apiKey.id, { grace_hours: grace }).then(
                    (k) => {
                      onOpenChange(false);
                      onRotated(k);
                    },
                    setError,
                  ).finally(() => setBusy(false));
                }}
              >
                <RotateCw />
                Rotate key
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Revoke: a reason and the typed prefix, so a revoke is never a slip of the mouse. */
export function RevokeKeyDialog({
  apiKey,
  onOpenChange,
  onRevoked,
}: {
  apiKey: ApiKeyMeta | null;
  onOpenChange: (o: boolean) => void;
  onRevoked: () => void;
}) {
  const { api } = useApp();
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const matches = apiKey !== null && typed === apiKey.prefix;
  const reset = () => {
    setReason('');
    setTyped('');
    setError(null);
  };
  return (
    <Dialog open={apiKey !== null} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o); }}>
      <DialogContent>
        <DialogHeader title="Revoke key" description="The next request with this key is refused. This cannot be undone." />
        {apiKey && (
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!matches || !reason.trim()) return;
              setBusy(true);
              api.revokeKey(apiKey.id, { confirm_prefix: typed, reason: reason.trim() }).then(
                () => {
                  reset();
                  onOpenChange(false);
                  onRevoked();
                },
                setError,
              ).finally(() => setBusy(false));
            }}
          >
            <Field label="Reason" htmlFor="revoke-reason" hint="Recorded in the audit log, e.g. key found in a public repository">
              <Textarea id="revoke-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} required />
            </Field>
            <Field
              label="Type this key's ID to confirm"
              htmlFor="revoke-prefix"
              hint={
                <span>
                  Key ID <span className="font-mono text-ink">{apiKey.prefix}</span>. An ID only, not the secret key.
                </span>
              }
              error={error instanceof ApiError && error.code === 'prefix_mismatch' ? error.message : undefined}
            >
              <Input
                id="revoke-prefix"
                value={typed}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                onChange={(e) => setTyped(e.target.value.trim())}
              />
            </Field>
            {error !== null && !(error instanceof ApiError && error.code === 'prefix_mismatch') && <ErrorNote error={error} />}
            <DialogFooter>
              <Button type="button" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={!matches || !reason.trim() || busy}>
                Revoke key
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Moment 2: key lifecycle. Each key is a bar from issue to expiry (or revocation)
// on a 120-day window; a rotation shows as the amber old key overlapping the new one.
// ---------------------------------------------------------------------------

const BAR: Record<ApiKeyMeta['status'], string> = {
  active: 'bg-emerald',
  rotating: 'bg-amber',
  revoked: 'bg-red',
  expired: 'bg-muted/50',
};

export function KeyLifecycle({ keys }: { keys: ApiKeyMeta[] }) {
  const now = Date.now();
  const start = now - 45 * D;
  const end = now + 75 * D;
  const span = end - start;
  const pct = (t: number) => `${(Math.min(Math.max(t, start), end) - start) / span * 100}%`;
  const ticks = useMemo(() => {
    const out: { at: number; label: string }[] = [];
    const d = new Date(start);
    d.setUTCDate(1);
    d.setUTCHours(0, 0, 0, 0);
    while (d.getTime() <= end) {
      if (d.getTime() >= start) out.push({ at: d.getTime(), label: d.toLocaleString('en-GB', { month: 'short' }) });
      d.setUTCMonth(d.getUTCMonth() + 1);
    }
    return out;
  }, [start, end]);
  const shown = keys.filter((k) => new Date(k.expires_at).getTime() > start || (k.revoked_at && new Date(k.revoked_at).getTime() > start)).slice(0, 6);

  if (shown.length === 0) {
    return <p className="py-6 text-[13px] text-muted">No keys in the last 45 days. Generated keys appear here with their expiry.</p>;
  }

  return (
    <div className="grid gap-2" role="img" aria-label="Key lifetimes from 45 days ago to 75 days ahead">
      <div className="relative ml-[156px] h-5">
        {ticks.map((t) => (
          <span key={t.at} className="absolute -translate-x-1/2 font-mono text-[11px] text-muted" style={{ left: pct(t.at) }}>
            {t.label}
          </span>
        ))}
      </div>
      <div className="relative grid gap-2">
        {/* gridlines + today */}
        <div className="pointer-events-none absolute inset-y-0 right-0 left-[156px]">
          {ticks.map((t) => (
            <span key={t.at} className="absolute inset-y-0 w-px bg-chart-grid" style={{ left: pct(t.at) }} />
          ))}
          <span className="absolute inset-y-[-6px] w-px bg-ink" style={{ left: pct(now) }} />
        </div>
        {shown.map((k) => {
          const from = new Date(k.created_at).getTime();
          const to = k.revoked_at ? new Date(k.revoked_at).getTime() : new Date(k.expires_at).getTime();
          return (
            <div key={k.id} className="relative flex h-7 items-center">
              <div className="w-[156px] shrink-0 pr-3">
                <PrefixChip prefix={k.prefix.replace(/^(igw_\w+_\w{4})\w+$/, '$1…')} title={k.prefix} />
              </div>
              <div className="relative h-full flex-1">
                <span
                  className={cn('absolute top-1/2 h-2 -translate-y-1/2 rounded-full', BAR[k.status])}
                  style={{ left: pct(from), width: `calc(${pct(to)} - ${pct(from)})`, minWidth: 4 }}
                  title={`${k.prefix}: ${fmtDate(k.created_at)} to ${fmtDate(k.expires_at)}`}
                />
              </div>
            </div>
          );
        })}
      </div>
      <div className="ml-[156px] flex flex-wrap gap-x-4 gap-y-1 pt-1 text-[12px] text-muted">
        <span className="font-mono">Today {fmtDate(new Date(now).toISOString())}</span>
        {(['active', 'rotating', 'revoked', 'expired'] as const)
          .filter((s) => shown.some((k) => k.status === s))
          .map((s) => (
            <span key={s} className="inline-flex items-center gap-1.5">
              <span className={cn('h-2 w-3 rounded-full', BAR[s])} />
              {s === 'rotating' ? 'Rotating (grace period)' : s[0]!.toUpperCase() + s.slice(1)}
            </span>
          ))}
      </div>
    </div>
  );
}

export function lastUsed(k: ApiKeyMeta) {
  return k.last_used_at ? relative(k.last_used_at) : 'Not used yet';
}
