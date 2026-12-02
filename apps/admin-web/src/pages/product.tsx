import type { ApiKeyMeta, Dataset, NewApiKey, Product } from '@igw/core/schemas';
import { ArrowLeft, KeyRound, Pencil, RotateCw } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Label, Textarea } from '@/components/ui/form';
import { Table, TableCell, TableEmpty, TableHead, TableRow, usePagination } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EnvTag, ErrorNote, KeyStatusPill, Loading, PrefixChip, ReadOnlyNote } from '@/components/gateway';
import { GenerateKeyDialog, KeyLifecycle, RevokeKeyDialog, RotateKeyDialog, ShowOnceDialog, lastUsed } from '@/components/keys';
import { ApiError, type ScopeGrant } from '@/lib/api';
import { useApp, useLoad } from '@/lib/app-context';
import { ConnectorTab } from './connector-tab';
import { describeAction, fmtDate, fmtDateTime, relative, who } from '@/lib/format';
import { cn } from '@/lib/utils';

type Tab = 'keys' | 'scopes' | 'connector' | 'activity';

export function ProductPage({ id, tab }: { id: string; tab: Tab }) {
  const { api, isAdmin, navigate } = useApp();
  const product = useLoad(() => api.product(id), [api, id]);
  const keys = useLoad(() => api.keys(id), [api, id]);
  const [editing, setEditing] = useState(false);

  if (product.error) {
    return (
      <div className="grid gap-4">
        <BackLink />
        <ErrorNote error={product.error instanceof ApiError && product.error.status === 404 ? new Error('This product does not exist') : product.error} />
      </div>
    );
  }
  const p = product.data;
  // API keys are made on saved queries now (ADR-0014). A source only shows the older key
  // screens if it already has keys or dataset grants from before.
  const legacy = Boolean(p && ((keys.data?.length ?? 0) > 0 || p.scope_count > 0));
  const shownTab = legacy || tab === 'connector' || tab === 'activity' ? tab : 'connector';
  const refresh = () => {
    product.reload();
    keys.reload();
  };

  return (
    <div className="grid gap-6">
      <BackLink />
      {!p ? (
        <Loading />
      ) : (
        <>
          <ProductHeader p={p} legacy={legacy} onEdit={isAdmin ? () => setEditing(true) : undefined} />
          {legacy && (
            <Card>
              <CardHeader>
                <CardTitle>Older API keys: lifetimes</CardTitle>
                <span className="text-[13px] text-muted">45 days back, 75 days ahead</span>
              </CardHeader>
              <CardBody className="overflow-x-auto">
                <div className="min-w-[560px]">{keys.data ? <KeyLifecycle keys={keys.data} /> : <Loading />}</div>
              </CardBody>
            </Card>
          )}
          <Tabs value={shownTab} onValueChange={(t) => navigate(t === 'connector' ? `/products/${id}` : `/products/${id}/${t}`)}>
            <TabsList>
              <TabsTrigger value="connector">Data pull</TabsTrigger>
              <TabsTrigger value="activity">Activity</TabsTrigger>
              {legacy && <TabsTrigger value="keys">Older API keys</TabsTrigger>}
              {legacy && <TabsTrigger value="scopes">Older data access</TabsTrigger>}
            </TabsList>
            <TabsContent value="keys">
              <KeysTab product={p} keys={keys.data} error={keys.error} onChange={refresh} />
            </TabsContent>
            <TabsContent value="scopes">
              <ScopesTab productId={id} onChange={refresh} />
            </TabsContent>
            <TabsContent value="connector">
              <ConnectorTab product={p} />
            </TabsContent>
            <TabsContent value="activity">
              <ActivityTab productId={id} />
            </TabsContent>
          </Tabs>
          {isAdmin && <EditProductDialog product={p} open={editing} onOpenChange={setEditing} onSaved={refresh} />}
        </>
      )}
    </div>
  );
}

function BackLink() {
  const { navigate } = useApp();
  return (
    <a
      href="/products"
      onClick={(e) => {
        e.preventDefault();
        navigate('/products');
      }}
      className="inline-flex w-fit items-center gap-1 text-[13px] text-muted hover:text-ink"
    >
      <ArrowLeft className="size-3.5" /> Sources
    </a>
  );
}

/** Ownership spine + a faint wash of the environment colour, as in the reference panels. */
function ProductHeader({ p, legacy, onEdit }: { p: Product; legacy: boolean; onEdit: (() => void) | undefined }) {
  const tint = p.environment === 'prod' ? 'var(--sales)' : 'var(--commit)';
  return (
    <section
      className={cn('glass rounded-md border border-t-[3px] p-4 md:p-6', p.environment === 'prod' ? 'border-t-sales' : 'border-t-commit')}
      style={{ backgroundImage: `linear-gradient(120deg, color-mix(in oklab, ${tint} 7%, transparent), transparent 45%)` }}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="grid gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-[24px] leading-tight font-semibold text-ink">{p.name}</h1>
            {p.disabled_at && <span className="pill pill-slate">Disabled {fmtDate(p.disabled_at)}</span>}
          </div>
          {p.description && <p className="max-w-2xl text-[14px] text-muted">{p.description}</p>}
        </div>
        {onEdit && (
          <Button onClick={onEdit}>
            <Pencil />
            Edit details
          </Button>
        )}
      </div>
      <dl className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-4">
        <Fact label="Environment">
          <EnvTag env={p.environment} />
        </Fact>
        <Fact label="Owner">{p.owner_email}</Fact>
        {legacy && (
          <Fact label="Rate limit (older keys)">
            <span className="font-mono tabular">{p.rate_limit_per_min}</span> <span className="text-muted">requests / min per key</span>
          </Fact>
        )}
        <Fact label="Added">
          <span className="font-mono tabular">{fmtDate(p.created_at)}</span> <span className="text-muted">by {who(p.created_by)}</span>
        </Fact>
      </dl>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1">
      <dt className="label-caps">{label}</dt>
      <dd className="truncate text-[14px] text-ink">{children}</dd>
    </div>
  );
}

function KeysTab({ product, keys, error, onChange }: { product: Product; keys: ApiKeyMeta[] | undefined; error: unknown; onChange: () => void }) {
  const { isAdmin } = useApp();
  const [generating, setGenerating] = useState(false);
  const [rotating, setRotating] = useState<ApiKeyMeta | null>(null);
  const [revoking, setRevoking] = useState<ApiKeyMeta | null>(null);
  const [revealed, setRevealed] = useState<NewApiKey | null>(null);
  const full = product.live_keys >= 2;
  const blocked = product.disabled_at ? 'This product is disabled' : full ? 'Two active keys already. Revoke one to issue another' : null;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-muted">
          These keys read whole datasets (the older way). New keys are made on a saved query, on the Queries page. A key is shown in full only once, when
          it is created.
        </p>
        {isAdmin ? (
          <div className="flex items-center gap-3">
            {blocked && <span className="text-[12px] text-muted">{blocked}</span>}
            <Button variant="advance" disabled={blocked !== null} onClick={() => setGenerating(true)}>
              <KeyRound />
              Generate key
            </Button>
          </div>
        ) : (
          <ReadOnlyNote />
        )}
      </div>
      <Card className="overflow-hidden">
        {error ? (
          <div className="p-4">
            <ErrorNote error={error} />
          </div>
        ) : !keys ? (
          <div className="p-4">
            <Loading />
          </div>
        ) : (
          <Table>
            <thead>
              <tr>
                <TableHead>Key</TableHead>
                <TableHead>Label</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Issued</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>Last used</TableHead>
                {isAdmin && <TableHead className="text-right">Actions</TableHead>}
              </tr>
            </thead>
            <tbody>
              {keys.length === 0 ? (
                <TableEmpty colSpan={isAdmin ? 7 : 6}>
                  {isAdmin ? 'No keys yet. Generate one and hand it to the product team through their secret store.' : 'No keys yet'}
                </TableEmpty>
              ) : (
                keys.map((k) => (
                  <TableRow key={k.id}>
                    <TableCell>
                      <PrefixChip prefix={k.prefix} />
                    </TableCell>
                    <TableCell className="text-ink">{k.label || <span className="text-muted">No label</span>}</TableCell>
                    <TableCell>
                      <KeyStatusPill status={k.status} />
                    </TableCell>
                    <TableCell>
                      <span className="grid">
                        <span className="font-mono text-[13px] tabular">{fmtDate(k.created_at)}</span>
                        <span className="text-[12px] text-muted">by {who(k.created_by)}</span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <span className="grid">
                        <span className="font-mono text-[13px] tabular">{fmtDateTime(k.expires_at)}</span>
                        <span className={cn('text-[12px]', k.status === 'rotating' ? 'text-amber' : 'text-muted')}>
                          {k.status === 'revoked' ? 'Revoked' : relative(k.expires_at)}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className="text-[13px] text-muted">{lastUsed(k)}</TableCell>
                    {isAdmin && (
                      <TableCell className="text-right whitespace-nowrap">
                        {k.status === 'active' && (
                          <Button size="sm" variant="ghost" onClick={() => setRotating(k)}>
                            <RotateCw />
                            Rotate
                          </Button>
                        )}
                        {(k.status === 'active' || k.status === 'rotating') && (
                          <Button size="sm" variant="ghost" className="text-red hover:bg-red/5 hover:text-red" onClick={() => setRevoking(k)}>
                            Revoke
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))
              )}
            </tbody>
          </Table>
        )}
      </Card>

      {isAdmin && (
        <>
          <GenerateKeyDialog productId={product.id} open={generating} onOpenChange={setGenerating} onCreated={(k) => { setRevealed(k); onChange(); }} />
          <RotateKeyDialog apiKey={rotating} onOpenChange={(o) => !o && setRotating(null)} onRotated={(k) => { setRevealed(k); onChange(); }} />
          <RevokeKeyDialog apiKey={revoking} onOpenChange={(o) => !o && setRevoking(null)} onRevoked={onChange} />
          <ShowOnceDialog apiKey={revealed} env={product.environment} onDone={() => setRevealed(null)} />
        </>
      )}
    </div>
  );
}

function ScopesTab({ productId, onChange }: { productId: string; onChange: () => void }) {
  const { api, isAdmin } = useApp();
  const datasets = useLoad(() => api.datasets(), [api]);
  const scopes = useLoad(() => api.scopes(productId), [api, productId]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (scopes.data) setSelected(new Set(scopes.data.map((s) => s.scope)));
  }, [scopes.data]);

  if (datasets.error || scopes.error) return <ErrorNote error={datasets.error ?? scopes.error} />;
  if (!datasets.data || !scopes.data) return <Loading />;
  const granted = new Map<string, ScopeGrant>(scopes.data.map((s) => [s.scope, s]));
  const dirty = selected.size !== granted.size || [...selected].some((s) => !granted.has(s));

  return (
    <Card>
      <CardHeader>
        <div className="grid gap-1">
          <CardTitle>What this app can read</CardTitle>
          <p className="text-[13px] text-muted">
            Tick the datasets this app’s API keys may read. Nothing is shared until it is ticked, and changes apply from the next request. To share
            just part of the data, save a query on the Queries page instead: it gets its own key.
          </p>
        </div>
        {isAdmin && (
          <div className="flex items-center gap-3">
            {saved && !dirty && <span className="text-[12px] text-muted">Saved</span>}
            <Button
              variant="commit"
              disabled={!dirty || busy}
              onClick={() => {
                setBusy(true);
                setError(null);
                api.setScopes(productId, [...selected].sort()).then(
                  () => {
                    setSaved(true);
                    scopes.reload();
                    onChange();
                  },
                  setError,
                ).finally(() => setBusy(false));
              }}
            >
              Save access
            </Button>
          </div>
        )}
      </CardHeader>
      <CardBody className="grid gap-3">
        {error !== null && <ErrorNote error={error} />}
        <ul className="grid gap-2">
          {datasets.data.map((d: Dataset) => {
            const g = granted.get(d.scope);
            const checked = selected.has(d.scope);
            return (
              <li key={d.name}>
                <label
                  className={cn(
                    'flex items-start gap-3 rounded-sm border border-line p-3 transition-colors',
                    isAdmin && 'cursor-pointer hover:bg-hover/70',
                    checked && 'border-advance/50 bg-advance-tint/30',
                  )}
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={checked}
                    disabled={!isAdmin}
                    onCheckedChange={(v) => {
                      setSaved(false);
                      setSelected((s) => {
                        const next = new Set(s);
                        if (v === true) next.add(d.scope);
                        else next.delete(d.scope);
                        return next;
                      });
                    }}
                  />
                  <span className="grid min-w-0 flex-1 gap-1">
                    <span className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-mono text-[13px] font-medium text-ink">{d.scope}</span>
                      <span className="text-[12px] text-muted">
                        {g ? `Granted by ${g.granted_by}, ${fmtDate(g.granted_at)}` : 'Not granted'}
                      </span>
                    </span>
                    <span className="text-[13px] text-muted">{d.description}</span>
                    <span className="flex flex-wrap gap-1 pt-1">
                      {d.columns.map((c) => (
                        <span key={c} className="rounded-xs border border-line px-1.5 font-mono text-[11px] text-muted">
                          {c}
                        </span>
                      ))}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        {!isAdmin && <ReadOnlyNote />}
      </CardBody>
    </Card>
  );
}

function ActivityTab({ productId }: { productId: string }) {
  const { api } = useApp();
  const events = useLoad(() => api.audit(productId), [api, productId]);
  const page = usePagination(events.data ?? []);
  if (events.error) return <ErrorNote error={events.error} />;
  return (
    <Card className="overflow-hidden">
      {!events.data ? (
        <div className="p-4">
          <Loading />
        </div>
      ) : (
        <>
          <Table>
            <thead>
              <tr>
                <TableHead className="w-[180px]">When</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>What</TableHead>
              </tr>
            </thead>
            <tbody>
              {page.rows.length === 0 ? (
                <TableEmpty colSpan={3}>Every change to this product, its keys and its datasets will be listed here</TableEmpty>
              ) : (
                page.rows.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className="font-mono text-[13px] tabular text-muted">{fmtDateTime(e.at)}</TableCell>
                    <TableCell className="font-medium">{who(e.actor_id)}</TableCell>
                    <TableCell className="text-muted">
                      {describeAction(e.action, e.details)}
                      {typeof e.details['reason'] === 'string' && <span className="block text-[12px]">Reason: {e.details['reason']}</span>}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </tbody>
          </Table>
          {page.footer}
        </>
      )}
    </Card>
  );
}

function EditProductDialog({ product, open, onOpenChange, onSaved }: { product: Product; open: boolean; onOpenChange: (o: boolean) => void; onSaved: () => void }) {
  const { api } = useApp();
  const [email, setEmail] = useState(product.owner_email);
  const [description, setDescription] = useState(product.description);
  const [rate, setRate] = useState(String(product.rate_limit_per_min));
  const [disabled, setDisabled] = useState(product.disabled_at !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fields = error instanceof ApiError ? error.fields : {};

  useEffect(() => {
    if (open) {
      setEmail(product.owner_email);
      setDescription(product.description);
      setRate(String(product.rate_limit_per_min));
      setDisabled(product.disabled_at !== null);
      setError(null);
    }
  }, [open, product]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader title="Edit product" description={`${product.name}. The name and environment are fixed once registered.`} />
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            api.updateProduct(product.id, { owner_email: email, description, rate_limit_per_min: Number(rate), disabled }).then(
              () => {
                onOpenChange(false);
                onSaved();
              },
              setError,
            ).finally(() => setBusy(false));
          }}
        >
          <Field label="Owner email" htmlFor="e-email" error={fields['owner_email']}>
            <Input id="e-email" type="email" value={email} required onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Rate limit" htmlFor="e-rate" hint="Requests per minute, per key. Default 60" error={fields['rate_limit_per_min']}>
            <Input id="e-rate" type="number" min={1} max={10000} value={rate} className="font-mono" onChange={(e) => setRate(e.target.value)} />
          </Field>
          <Field label="Description" htmlFor="e-desc">
            <Textarea id="e-desc" value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="flex items-start gap-2 rounded-sm border border-line p-3">
            <Checkbox id="e-disabled" className="mt-0.5" checked={disabled} onCheckedChange={(v) => setDisabled(v === true)} />
            <div className="grid gap-0.5">
              <Label htmlFor="e-disabled">Disable this product</Label>
              <p className="text-[12px] text-muted">All its keys stop working immediately. Re-enabling restores the keys that have not expired.</p>
            </div>
          </div>
          {error !== null && Object.keys(fields).length === 0 && <ErrorNote error={error} />}
          <DialogFooter>
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="commit" disabled={busy}>
              Save changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
