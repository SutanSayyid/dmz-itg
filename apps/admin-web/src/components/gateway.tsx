import type { Environment, KeyStatus } from '@igw/core/schemas';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** The mark: one door with a keyhole. Flat, in ink. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={cn('size-6', className)}>
      <rect x="2.75" y="2.75" width="18.5" height="18.5" rx="5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <rect x="8" y="6.5" width="8" height="12" rx="1.5" fill="currentColor" />
      <circle cx="12" cy="11.25" r="1.4" fill="var(--card)" />
      <path d="M11.35 12.2h1.3l.35 2.55h-2z" fill="var(--card)" />
    </svg>
  );
}

/** "igw_dev_ek2SNpnXhbkT" -> "igw_dev_ek2S••••••••": enough to tell keys apart, like other API platforms show keys. */
export const maskedKey = (prefix: string) => {
  const m = /^(igw_(?:dev|prod|hook)_[A-Za-z0-9]{4})/.exec(prefix);
  return `${m ? m[1] : prefix.slice(0, 12)}${'•'.repeat(8)}`;
};

/**
 * A key after creation: masked, never the full key (that is shown once only).
 * Not selectable, so it is never mistaken for something to copy and use.
 * Mono, with the punched hole of a key tag.
 */
export function PrefixChip({ prefix, className, ...props }: { prefix: string } & ComponentProps<'span'>) {
  return (
    <span
      title="The full key was shown once, when it was created. It cannot be shown again."
      className={cn(
        'inline-flex h-6 items-center gap-1.5 rounded-xs border border-line bg-card/70 pr-2 pl-1.5 font-mono text-[12px] text-ink select-none',
        className,
      )}
      {...props}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full border border-muted/70" />
      {maskedKey(prefix)}
    </span>
  );
}

const STATUS: Record<KeyStatus, { label: string; tone: string }> = {
  active: { label: 'Active', tone: 'pill-emerald' },
  rotating: { label: 'Rotating', tone: 'pill-amber' },
  revoked: { label: 'Revoked', tone: 'pill-red' },
  expired: { label: 'Expired', tone: 'pill-slate' },
};

export function KeyStatusPill({ status }: { status: KeyStatus }) {
  const s = STATUS[status];
  return <span className={cn('pill', s.tone)}>{s.label}</span>;
}

/** Environment is ownership, so it is a spine, not a pill: indigo for dev, rose for prod. */
export function EnvTag({ env, className }: { env: Environment; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2 text-[13px] text-ink', className)}>
      <span aria-hidden="true" className={cn('h-3.5 w-[3px] rounded-full', env === 'prod' ? 'bg-sales' : 'bg-commit')} />
      {env === 'prod' ? 'Production' : 'Development'}
    </span>
  );
}

export const envSpine = (env: Environment) => (env === 'prod' ? 'border-t-sales' : 'border-t-commit');

/** Stat tile: accent on the 3px rule, never on the number. */
export function StatTile({
  label,
  value,
  note,
  rule,
}: {
  label: string;
  value: ReactNode;
  note: ReactNode;
  rule?: 'emerald' | 'amber' | 'red' | undefined;
}) {
  const ruleClass = rule === 'emerald' ? 'border-t-emerald' : rule === 'amber' ? 'border-t-amber' : rule === 'red' ? 'border-t-red' : 'border-t-line';
  return (
    <div className={cn('glass rounded-md border border-t-[3px] p-4', ruleClass)}>
      <p className="label-caps">{label}</p>
      <p className="mt-2 text-[30px] leading-none font-semibold tabular text-ink">{value}</p>
      <p className="mt-2 text-[13px] text-muted">{note}</p>
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="grid gap-1">
        <h1 className="text-[24px] leading-tight font-semibold text-ink">{title}</h1>
        {description && <p className="text-[14px] text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
    </div>
  );
}

export function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 className="label-caps">{children}</h2>
      {action}
    </div>
  );
}

export function ReadOnlyNote() {
  return (
    <p className="text-[13px] text-muted">
      You have read-only access. Ask a gateway admin to make changes.
    </p>
  );
}

/** Generic loading / error states used by every page. */
export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="grid gap-3" aria-busy="true" aria-label={label}>
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-11 rounded-sm bg-line/40" />
      ))}
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  return (
    <p role="alert" className="rounded-sm border border-red/30 bg-red/5 px-3 py-2 text-[13px] text-red">
      {error instanceof Error ? error.message : 'Something went wrong'}
    </p>
  );
}
