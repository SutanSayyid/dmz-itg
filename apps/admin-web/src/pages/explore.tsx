import { ArrowLeft, Check, Copy, Play, Plus, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox, Input, Label, Segmented, Textarea } from '@/components/ui/form';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableCell, TableEmpty, TableHead, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ErrorNote, Loading, PageHeader, SectionLabel } from '@/components/gateway';
import type { ExploreDataset, ExploreResult, SqlResult } from '@/lib/api';
import { useApp, useLoad } from '@/lib/app-context';
import { cn } from '@/lib/utils';

/**
 * Explore (ADR-0011): look at a dataset before any key exists. The Builder
 * sends exactly the /v1 query parameters, so the preview is what a product's
 * key will get, and the URL below it is ready for a dashboard. Raw SQL is a
 * separate admin-only tab that runs read-only as the explorer role.
 */

type Fn = 'sum' | 'avg' | 'min' | 'max';
const FNS: Fn[] = ['sum', 'avg', 'min', 'max'];
type Op = 'eq' | 'gte' | 'lte';
interface Filter {
  id: number;
  column: string;
  op: Op;
  value: string;
}

const asText = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : v === null || v === undefined ? '—' : JSON.stringify(v);
const numberFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const isNumericType = (t: string) => t === 'integer' || t === 'numeric';
const asNumber = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : null);

/** Data API base for the copy-paste URL: same origin in the cloud (/v1), port 8000 on a laptop. */
export const dataApiBase = () =>
  ['localhost', '127.0.0.1'].includes(window.location.hostname) ? 'http://localhost:8000' : window.location.origin;

export function ExplorePage({ name }: { name: string }) {
  const { api, isAdmin, navigate } = useApp();
  const datasets = useLoad(() => api.exploreDatasets(), [api]);
  const def = datasets.data?.find((d) => d.name === name);

  return (
    <div className="grid gap-6">
      <div>
        <Button variant="ghost" size="sm" className="-ml-3" onClick={() => navigate('/datasets')}>
          <ArrowLeft />
          Datasets
        </Button>
      </div>
      <PageHeader
        title={name}
        description={def ? `${def.description}. Preview what a product's key will return, then copy the request into its dashboard.` : undefined}
      />
      {datasets.error ? (
        <ErrorNote error={datasets.error} />
      ) : !datasets.data ? (
        <Loading />
      ) : !def ? (
        <p className="text-muted">This dataset is not on the allowlist.</p>
      ) : (
        <Tabs defaultValue="builder">
          <TabsList>
            <TabsTrigger value="builder">Query builder</TabsTrigger>
            {isAdmin && <TabsTrigger value="sql">SQL</TabsTrigger>}
          </TabsList>
          <TabsContent value="builder">
            <Builder def={def} />
          </TabsContent>
          {isAdmin && (
            <TabsContent value="sql">
              <SqlConsole def={def} />
            </TabsContent>
          )}
        </Tabs>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ builder */

function Builder({ def }: { def: ExploreDataset }) {
  const { api } = useApp();
  const numeric = def.columns.filter((c) => isNumericType(c.type));
  const [filters, setFilters] = useState<Filter[]>([]);
  const [groupBy, setGroupBy] = useState<string[]>([]);
  const [metrics, setMetrics] = useState<Record<string, Fn | ''>>({});
  const [count, setCount] = useState(false);
  const [orderBy, setOrderBy] = useState('');
  const [desc, setDesc] = useState<'desc' | 'asc'>('desc');
  const [limit, setLimit] = useState('');
  const [result, setResult] = useState<ExploreResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const metricNames = Object.entries(metrics).flatMap(([c, fn]) => (fn ? [`${fn}_${c}`] : []));
  const aggregate = groupBy.length > 0 || metricNames.length > 0 || count;
  const outputs = [...groupBy, ...metricNames, ...(count ? ['row_count'] : [])];

  const params = (() => {
    const p: Record<string, string> = {};
    const eq = new Map<string, string[]>();
    for (const f of filters) {
      const v = f.value.trim();
      if (!v) continue;
      if (f.op === 'eq') eq.set(f.column, [...(eq.get(f.column) ?? []), ...v.split(',').map((s) => s.trim()).filter(Boolean)]);
      else p[`f.${f.column}.${f.op}`] = v;
    }
    for (const [c, vs] of eq) p[`f.${c}`] = vs.join(',');
    if (groupBy.length) p['group_by'] = groupBy.join(',');
    for (const fn of FNS) {
      const cols = Object.entries(metrics).filter(([, f]) => f === fn).map(([c]) => c);
      if (cols.length) p[fn] = cols.join(',');
    }
    if (count) p['count'] = '1';
    if (aggregate && orderBy && outputs.includes(orderBy)) p['order_by'] = `${desc === 'desc' ? '-' : ''}${orderBy}`;
    if (aggregate && limit.trim()) p['limit'] = limit.trim();
    return p;
  })();

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.exploreQuery(def.name, params));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const nextId = filters.reduce((m, f) => Math.max(m, f.id), 0) + 1;
  const toggleGroup = (c: string) => setGroupBy((g) => (g.includes(c) ? g.filter((x) => x !== c) : [...g, c]));

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)] lg:items-start">
      <Card className="grid gap-6 p-4">
        <div className="grid gap-3">
          <SectionLabel
            action={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setFilters((f) => [...f, { id: nextId, column: def.columns[0]!.name, op: 'eq', value: '' }])}
              >
                <Plus />
                Add
              </Button>
            }
          >
            Filters
          </SectionLabel>
          {filters.length === 0 && <p className="text-[13px] text-muted">All rows. Add a filter to narrow them down.</p>}
          {filters.map((f) => {
            const col = def.columns.find((c) => c.name === f.column)!;
            const set = (patch: Partial<Filter>) => setFilters((all) => all.map((x) => (x.id === f.id ? { ...x, ...patch } : x)));
            return (
              <div key={f.id} className="grid grid-cols-[1fr_auto_auto] gap-2">
                <Select value={f.column} onValueChange={(v) => set({ column: v, op: 'eq' })}>
                  <SelectTrigger aria-label="Column">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {def.columns.map((c) => (
                      <SelectItem key={c.name} value={c.name}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={f.op} onValueChange={(v) => set({ op: v as Op })}>
                  <SelectTrigger aria-label="Operator" className="w-[88px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="eq">is</SelectItem>
                    {col.type !== 'text' && col.type !== 'boolean' && <SelectItem value="gte">from</SelectItem>}
                    {col.type !== 'text' && col.type !== 'boolean' && <SelectItem value="lte">to</SelectItem>}
                  </SelectContent>
                </Select>
                <Button variant="ghost" size="icon" aria-label="Remove filter" onClick={() => setFilters((all) => all.filter((x) => x.id !== f.id))}>
                  <X />
                </Button>
                <Input
                  aria-label={`${f.column} value`}
                  className="col-span-3 h-9 font-mono text-[13px]"
                  placeholder={
                    col.type === 'month' ? '2025-06' : col.type === 'date' ? '2025-06-30' : col.type === 'timestamp' ? '2025-06-30T08:00:00Z' : col.type === 'boolean' ? 'true or false' : f.op === 'eq' ? 'one value, or several separated by commas' : 'value'}
                  value={f.value}
                  onChange={(e) => set({ value: e.target.value })}
                />
              </div>
            );
          })}
        </div>

        <div className="grid gap-3">
          <SectionLabel>Group by</SectionLabel>
          <div className="flex flex-wrap gap-2">
            {def.columns.map((c) => (
              <button
                key={c.name}
                type="button"
                aria-pressed={groupBy.includes(c.name)}
                onClick={() => toggleGroup(c.name)}
                className={cn(
                  'h-8 rounded-sm border px-2.5 font-mono text-[12px] transition-colors duration-150',
                  groupBy.includes(c.name) ? 'border-advance bg-advance-tint text-on-tint' : 'border-line text-muted hover:text-ink',
                )}
              >
                {c.name}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-3">
          <SectionLabel>Measures</SectionLabel>
          {numeric.map((c) => (
            <div key={c.name} className="flex items-center justify-between gap-3">
              <span className="truncate font-mono text-[13px] text-ink">{c.name}</span>
              <Select value={metrics[c.name] || 'none'} onValueChange={(v) => setMetrics((m) => ({ ...m, [c.name]: v === 'none' ? '' : (v as Fn) }))}>
                <SelectTrigger aria-label={`Measure for ${c.name}`} className="w-[96px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">—</SelectItem>
                  {FNS.map((fn) => (
                    <SelectItem key={fn} value={fn}>
                      {fn}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Checkbox id="count" checked={count} onCheckedChange={(v) => setCount(v === true)} />
            <Label htmlFor="count">Count rows</Label>
          </div>
        </div>

        {aggregate && (
          <div className="grid gap-3">
            <SectionLabel>Sort and limit</SectionLabel>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={orderBy && outputs.includes(orderBy) ? orderBy : 'none'} onValueChange={(v) => setOrderBy(v === 'none' ? '' : v)}>
                <SelectTrigger aria-label="Sort by" className="min-w-[150px] flex-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Default order</SelectItem>
                  {outputs.map((o) => (
                    <SelectItem key={o} value={o}>
                      {o}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Segmented
                label="Direction"
                value={desc}
                onChange={setDesc}
                options={[
                  { value: 'desc', label: 'high→low' },
                  { value: 'asc', label: 'low→high' },
                ]}
              />
            </div>
            <Input aria-label="Limit" inputMode="numeric" className="h-9 w-36 font-mono text-[13px]" placeholder="max 1000" value={limit} onChange={(e) => setLimit(e.target.value)} />
          </div>
        )}

        <Button variant="advance" onClick={() => void run()} disabled={busy}>
          <Play />
          {busy ? 'Running' : 'Run query'}
        </Button>
      </Card>

      <div className="grid min-w-0 gap-6">
        <ApiRequest path={`/v1/datasets/${def.name}${Object.keys(params).length ? `?${new URLSearchParams(params).toString()}` : ''}`} rowMode={!aggregate} />
        {error ? <ErrorNote error={error} /> : null}
        {!result && !error && (
          <Card className="p-6 text-[14px] text-muted">Choose filters or measures, then Run query. Results show here exactly as the data API returns them.</Card>
        )}
        {result && (
          <>
            <BarChart result={result} />
            <ResultTable
              columns={result.columns}
              rows={result.rows}
              caption={
                result.mode === 'rows'
                  ? `First ${result.rows.length} rows (the API pages through the rest with next_cursor)`
                  : `${result.rows.length} ${result.rows.length === 1 ? 'group' : 'groups'}`
              }
            />
          </>
        )}
      </div>
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        });
      }}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? 'Copied' : label}
    </Button>
  );
}

/** The same query as a data API call: what a dashboard pastes in, with its own key. */
function ApiRequest({ path, rowMode }: { path: string; rowMode: boolean }) {
  const url = `${dataApiBase()}${path}`;
  const curl = `curl -H "Authorization: Bearer $IGW_API_KEY" '${url}'`;
  return (
    <Card className="grid gap-3 p-4">
      <SectionLabel action={<CopyButton text={curl} label="Copy curl" />}>Data API request</SectionLabel>
      <p className="font-mono text-[13px] leading-6 break-all text-ink">
        <span className="text-muted">GET </span>
        {url}
      </p>
      <p className="text-[12px] text-muted">
        Send it with the product's key in <span className="font-mono">Authorization: Bearer</span>. The product needs the{' '}
        <span className="font-mono">read:dataset.{path.split('/')[3]?.split('?')[0]}</span> scope.
        {rowMode ? ' Row results come 100 per page; pass next_cursor as cursor for the next page.' : ' Grouped results come in one response, up to 1,000 groups.'}
      </p>
    </Card>
  );
}

/**
 * One measure across one dimension: horizontal bars, single series, so no
 * legend (the title names it). Value at the tip, hover for the exact figure.
 * Colour: --chart-bar, checked with the dataviz validator against both card surfaces.
 */
function BarChart({ result }: { result: ExploreResult }) {
  const [hover, setHover] = useState<number | null>(null);
  if (result.mode !== 'aggregate' || result.columns.length < 2) return null;
  const dim = result.columns[0]!;
  const measure = result.columns[1]!;
  const points = result.rows.map((r) => ({ label: asText(r[dim]), value: asNumber(r[measure]) }));
  if (points.length < 2 || points.length > 24 || points.some((p) => p.value === null) || asNumber(result.rows[0]![dim]) !== null) return null;
  const max = Math.max(...points.map((p) => Math.abs(p.value!)), 1);

  return (
    <Card className="grid gap-4 p-4">
      <SectionLabel>
        {measure} by {dim}
      </SectionLabel>
      <div className="grid gap-1.5" role="img" aria-label={`${measure} by ${dim}, bar chart. The same figures are in the table below.`}>
        {points.map((p, i) => (
          <div
            key={p.label}
            className={cn('relative grid grid-cols-[minmax(0,120px)_minmax(0,1fr)] items-center gap-3 rounded-xs py-1', hover === i && 'bg-hover/70')}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
          >
            <span className="truncate text-right text-[13px] text-muted">{p.label}</span>
            <span className="flex min-w-0 items-center gap-2">
              <span className="h-4 rounded-r-[4px] bg-chart-bar" style={{ width: `${Math.max((Math.abs(p.value!) / max) * 85, 0.5)}%` }} />
              <span className="font-mono text-[12px] tabular text-ink">{numberFmt.format(p.value!)}</span>
            </span>
            {hover === i && (
              <span className="pointer-events-none absolute -top-8 left-[132px] z-10 rounded-xs bg-tooltip px-2 py-1 font-mono text-[12px] whitespace-nowrap text-card">
                {p.label} · {measure} {numberFmt.format(p.value!)}
              </span>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}

function Cell({ value }: { value: unknown }): ReactNode {
  if (value === null || value === undefined) return <span className="text-muted">—</span>;
  if (typeof value === 'object') return <span className="font-mono text-[12px]">{JSON.stringify(value)}</span>;
  return asText(value);
}

export function ResultTable({ columns, rows, caption }: { columns: string[]; rows: Record<string, unknown>[]; caption: string }) {
  const numericCol = (c: string) => rows.length > 0 && rows.every((r) => r[c] === null || asNumber(r[c]) !== null);
  return (
    <Card className="overflow-hidden">
      <Table>
        <thead>
          <tr>
            {columns.map((c) => (
              <TableHead key={c} className={cn('font-mono', numericCol(c) && 'text-right')}>
                {c}
              </TableHead>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <TableEmpty colSpan={Math.max(columns.length, 1)}>No rows match. Loosen a filter and run again.</TableEmpty>
          ) : (
            rows.map((r, i) => (
              <TableRow key={i}>
                {columns.map((c) => (
                  <TableCell key={c} className={cn('text-[13px] whitespace-nowrap', numericCol(c) && 'text-right font-mono tabular')}>
                    <Cell value={r[c]} />
                  </TableCell>
                ))}
              </TableRow>
            ))
          )}
        </tbody>
      </Table>
      <p className="border-t border-line px-3 py-2 text-[12px] text-muted">{caption}</p>
    </Card>
  );
}

/* ---------------------------------------------------------------------- SQL */

function SqlConsole({ def }: { def: ExploreDataset }) {
  const { api } = useApp();
  const [sql, setSql] = useState(() => {
    const dim = def.columns.find((c) => c.type === 'text')?.name;
    const num = def.columns.find((c) => isNumericType(c.type))?.name;
    if (def.kind === 'published') {
      // Published rows are JSON objects in one shared table, one dataset per name.
      const cols = def.columns.map((c) => `data->>'${c.name}' AS ${c.name}`).join(',\n       ');
      return `SELECT ${cols}\nFROM published.rows\nWHERE dataset = '${def.name}'\nLIMIT 50`;
    }
    return dim && num
      ? `SELECT ${dim}, sum(${num}) AS total\nFROM curated.${def.name}\nGROUP BY ${dim}\nORDER BY total DESC`
      : `SELECT *\nFROM curated.${def.name}\nLIMIT 50`;
  });
  const [result, setResult] = useState<SqlResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.exploreSql(sql));
    } catch (err) {
      setResult(null);
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6">
      <Card className="grid gap-3 p-4">
        <Textarea
          aria-label="SQL"
          spellCheck={false}
          className="min-h-40 font-mono text-[13px]"
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void run();
            }
          }}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-[640px] text-[12px] text-muted">
            One SELECT, read-only, as the explorer role: curated data only, never keys, sessions or connectors. Stops after 5 seconds and
            returns the first 1,000 rows. Every statement is written to the audit log with your name. Products cannot send SQL: give them
            the query builder's request instead.
          </p>
          <Button variant="advance" onClick={() => void run()} disabled={busy || !sql.trim()}>
            <Play />
            {busy ? 'Running' : 'Run'}
            <span className="font-mono text-[11px] opacity-70">Ctrl+Enter</span>
          </Button>
        </div>
      </Card>
      {error ? <ErrorNote error={error} /> : null}
      {result && (
        <ResultTable
          columns={result.columns}
          rows={result.rows}
          caption={`${result.rows.length}${result.truncated ? '+ rows (stopped at 1,000)' : result.rows.length === 1 ? ' row' : ' rows'} in ${result.ms} ms`}
        />
      )}
    </div>
  );
}
