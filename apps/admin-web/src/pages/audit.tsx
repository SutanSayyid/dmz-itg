import { useMemo, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableCell, TableEmpty, TableHead, TableRow, usePagination } from '@/components/ui/table';
import { ErrorNote, Loading, PageHeader } from '@/components/gateway';
import { useApp, useLoad } from '@/lib/app-context';
import { describeAction, fmtDateTime, who } from '@/lib/format';

const AREAS = [
  { value: 'all', label: 'All actions' },
  { value: 'product', label: 'Products' },
  { value: 'key', label: 'Keys' },
  { value: 'scope', label: 'Datasets' },
  { value: 'auth', label: 'Sign-ins' },
];

export function AuditPage() {
  const { api } = useApp();
  const events = useLoad(() => api.audit(), [api]);
  const products = useLoad(() => api.products(), [api]);
  const [area, setArea] = useState('all');
  const [product, setProduct] = useState('all');

  const names = useMemo(() => new Map((products.data ?? []).map((p) => [p.id, p.name])), [products.data]);
  const filtered = useMemo(
    () =>
      (events.data ?? []).filter(
        (e) => (area === 'all' || e.action.startsWith(`${area}.`)) && (product === 'all' || e.details['product_id'] === product),
      ),
    [events.data, area, product],
  );
  const page = usePagination(filtered, 20);

  return (
    <div className="grid gap-6">
      <PageHeader title="Audit log" description="Append-only. Nobody, including admins, can edit or delete an entry" />
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-line p-3">
          <Select value={area} onValueChange={setArea}>
            <SelectTrigger className="w-[160px]" aria-label="Filter by action">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AREAS.map((a) => (
                <SelectItem key={a.value} value={a.value}>
                  {a.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={product} onValueChange={setProduct}>
            <SelectTrigger className="w-[220px]" aria-label="Filter by product">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All products</SelectItem>
              {(products.data ?? []).map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="ml-auto font-mono text-[12px] tabular text-muted">{filtered.length} entries</span>
        </div>
        {events.error ? (
          <div className="p-4">
            <ErrorNote error={events.error} />
          </div>
        ) : !events.data ? (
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
                  <TableHead>Product</TableHead>
                  <TableHead>From</TableHead>
                </tr>
              </thead>
              <tbody>
                {page.rows.length === 0 ? (
                  <TableEmpty colSpan={5}>No entries match these filters</TableEmpty>
                ) : (
                  page.rows.map((e) => {
                    const pid = typeof e.details['product_id'] === 'string' ? e.details['product_id'] : null;
                    return (
                      <TableRow key={e.id}>
                        <TableCell className="font-mono text-[13px] tabular whitespace-nowrap text-muted">{fmtDateTime(e.at)}</TableCell>
                        <TableCell className="font-medium whitespace-nowrap">{who(e.actor_id)}</TableCell>
                        <TableCell className="text-muted">
                          {describeAction(e.action, e.details)}
                          {typeof e.details['reason'] === 'string' && <span className="block text-[12px]">Reason: {e.details['reason']}</span>}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{pid ? (names.get(pid) ?? '—') : '—'}</TableCell>
                        <TableCell className="font-mono text-[12px] text-muted">{e.ip ?? '—'}</TableCell>
                      </TableRow>
                    );
                  })
                )}
              </tbody>
            </Table>
            {page.footer}
          </>
        )}
      </Card>
      <p className="text-[13px] text-muted">CSV export arrives with the hardening phase (Phase 5).</p>
    </div>
  );
}
