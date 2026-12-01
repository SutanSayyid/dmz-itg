import type { Environment, Product } from '@igw/core/schemas';
import { Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Field, Input, Label, Textarea } from '@/components/ui/form';
import { Table, TableCell, TableEmpty, TableHead, TableRow, usePagination } from '@/components/ui/table';
import { EnvTag, ErrorNote, Loading, PageHeader, ReadOnlyNote } from '@/components/gateway';
import { ApiError } from '@/lib/api';
import { useApp, useLoad } from '@/lib/app-context';
import { fmtDate, relative } from '@/lib/format';
import { cn } from '@/lib/utils';

export function ProductsPage() {
  const { api, isAdmin, navigate } = useApp();
  const products = useLoad(() => api.products(), [api]);
  const [query, setQuery] = useState('');
  const [registering, setRegistering] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = products.data ?? [];
    return q ? rows.filter((p) => `${p.name} ${p.owner_email} ${p.environment}`.toLowerCase().includes(q)) : rows;
  }, [products.data, query]);
  const page = usePagination(filtered);

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Products"
        description="Each product gets its own API keys and its own list of readable datasets"
        actions={
          isAdmin && (
            <Button variant="advance" onClick={() => setRegistering(true)}>
              <Plus />
              Register product
            </Button>
          )
        }
      />
      {!isAdmin && <ReadOnlyNote />}

      <Card className="overflow-hidden">
        <div className="flex items-center gap-3 border-b border-line p-3">
          <div className="relative w-full max-w-sm">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <Input aria-label="Search products" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} className="h-9 pl-9" />
          </div>
        </div>
        {products.error ? (
          <div className="p-4">
            <ErrorNote error={products.error} />
          </div>
        ) : !products.data ? (
          <div className="p-4">
            <Loading />
          </div>
        ) : (
          <>
            <Table>
              <thead>
                <tr>
                  <TableHead>Product</TableHead>
                  <TableHead>Environment</TableHead>
                  <TableHead className="hidden md:table-cell">Owner</TableHead>
                  <TableHead className="text-right">Live keys</TableHead>
                  <TableHead className="hidden text-right md:table-cell">Datasets</TableHead>
                  <TableHead className="hidden md:table-cell">Next expiry</TableHead>
                </tr>
              </thead>
              <tbody>
                {page.rows.length === 0 ? (
                  <TableEmpty colSpan={6}>
                    {query ? 'No product matches that search' : isAdmin ? 'No products yet. Register the first product to issue it a key.' : 'No products yet'}
                  </TableEmpty>
                ) : (
                  page.rows.map((p) => <ProductRow key={p.id} p={p} onOpen={() => navigate(`/products/${p.id}`)} />)
                )}
              </tbody>
            </Table>
            {page.footer}
          </>
        )}
      </Card>

      <RegisterProductDialog
        open={registering}
        onOpenChange={setRegistering}
        onCreated={(p) => navigate(`/products/${p.id}`)}
      />
    </div>
  );
}

function ProductRow({ p, onOpen }: { p: Product; onOpen: () => void }) {
  const soon = p.next_expiry && new Date(p.next_expiry).getTime() - Date.now() < 14 * 86_400_000;
  return (
    <TableRow className="cursor-pointer" onClick={onOpen}>
      <TableCell>
        <a
          href={`/products/${p.id}`}
          onClick={(e) => {
            e.preventDefault();
            onOpen();
          }}
          className="font-medium text-ink hover:underline"
        >
          {p.name}
        </a>
        {p.disabled_at && <span className="ml-2 pill pill-slate">Disabled</span>}
      </TableCell>
      <TableCell>
        <EnvTag env={p.environment} />
      </TableCell>
      <TableCell className="hidden text-muted md:table-cell">{p.owner_email}</TableCell>
      <TableCell className="text-right font-mono tabular">
        {p.live_keys}
        <span className="text-muted"> / 2</span>
      </TableCell>
      <TableCell className="hidden text-right font-mono tabular md:table-cell">{p.scope_count}</TableCell>
      <TableCell className="hidden md:table-cell">
        {p.next_expiry ? (
          <span className="grid">
            <span className="font-mono text-[13px] tabular">{fmtDate(p.next_expiry)}</span>
            <span className={cn('text-[12px]', soon ? 'text-amber' : 'text-muted')}>{relative(p.next_expiry)}</span>
          </span>
        ) : (
          <span className="text-muted">No live key</span>
        )}
      </TableCell>
    </TableRow>
  );
}

function RegisterProductDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated: (p: Product) => void;
}) {
  const { api } = useApp();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [env, setEnv] = useState<Environment>('dev');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const fields = error instanceof ApiError ? error.fields : {};

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setError(null); onOpenChange(o); }}>
      <DialogContent>
        <DialogHeader title="Register product" description="The product starts with no keys and no datasets. Nothing can be read until you grant it." />
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            api.createProduct({ name, owner_email: email, environment: env, description }).then(
              (p) => {
                onOpenChange(false);
                setName('');
                setEmail('');
                setDescription('');
                onCreated(p);
              },
              setError,
            ).finally(() => setBusy(false));
          }}
        >
          <Field label="Name" htmlFor="p-name" error={fields['name']}>
            <Input id="p-name" value={name} maxLength={100} required onChange={(e) => setName(e.target.value)} aria-invalid={!!fields['name']} />
          </Field>
          <Field label="Owner email" htmlFor="p-email" hint="The person responsible for this product's keys" error={fields['owner_email']}>
            <Input id="p-email" type="email" value={email} required onChange={(e) => setEmail(e.target.value)} aria-invalid={!!fields['owner_email']} />
          </Field>
          <div className="grid gap-2">
            <Label>Environment</Label>
            <div role="radiogroup" aria-label="Environment" className="grid grid-cols-2 gap-3">
              {(['dev', 'prod'] as const).map((e) => (
                <button
                  key={e}
                  type="button"
                  role="radio"
                  aria-checked={env === e}
                  onClick={() => setEnv(e)}
                  className={cn(
                    'grid gap-1 rounded-sm border border-t-[3px] p-3 text-left transition-colors',
                    e === 'prod' ? 'border-t-sales' : 'border-t-commit',
                    env === e ? 'border-x-advance border-b-advance bg-advance-tint/40' : 'border-x-line border-b-line hover:bg-hover',
                  )}
                >
                  <span className="text-[14px] font-medium text-ink">{e === 'prod' ? 'Production' : 'Development'}</span>
                  <span className="font-mono text-[12px] text-muted">igw_{e}_…</span>
                </button>
              ))}
            </div>
          </div>
          <Field label="Description" htmlFor="p-desc" hint="What the product does with the data">
            <Textarea id="p-desc" value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          {error !== null && Object.keys(fields).length === 0 && <ErrorNote error={error} />}
          <DialogFooter>
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="advance" disabled={busy}>
              Register product
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
