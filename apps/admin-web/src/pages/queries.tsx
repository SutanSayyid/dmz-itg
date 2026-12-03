import type { ApiKeyMeta, NewApiKey, ParamType, QueryTable } from '@igw/core/schemas';
import { PARAM_TYPES, detectParams } from '@igw/core/schemas';
import { ArrowLeft, Check, ChevronRight, Copy, FileCode2, KeyRound, Play, Plus, Search, Table2 } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Textarea } from '@/components/ui/form';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableCell, TableEmpty, TableHead, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ErrorNote, KeyStatusPill, Loading, PageHeader, PrefixChip } from '@/components/gateway';
import { GenerateKeyDialog, RevokeKeyDialog, lastUsed } from '@/components/keys';
import { ApiError, type SqlResult } from '@/lib/api';
import { useApp, useLoad } from '@/lib/app-context';
import { fmtDate, relative, who } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ResultTable, dataApiBase } from './explore';

/**
 * Queries (Phase 7, ADR-0014): write SQL against the pulled tables, save it,
 * and give each saved query its own API key, like SAP Business One Service
 * Layer SQL queries. Apps call GET /v1/queries/<code> with parameter values.
 */

const TYPE_LABEL: Record<ParamType, string> = {
  text: 'Text',
  integer: 'Whole number',
  numeric: 'Number',
  date: 'Date (yyyy-mm-dd)',
  timestamp: 'Date and time',
  boolean: 'Yes / no (true, false)',
};

// ---------------------------------------------------------------- list page

export function QueriesPage() {
  const { api, isAdmin, navigate } = useApp();
  const queries = useLoad(() => api.savedQueries(), [api]);

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Queries"
        description="Shape the data an app needs with SQL, save it, then give that app its own key to call it."
        actions={
          isAdmin && (
            <Button variant="advance" onClick={() => navigate('/queries/new')}>
              <Plus />
              New query
            </Button>
          )
        }
      />
      {queries.error ? (
        <ErrorNote error={queries.error} />
      ) : !queries.data ? (
        <Loading />
      ) : queries.data.length === 0 ? (
        <Card>
          <CardBody className="grid gap-5 py-8">
            <p className="text-[15px] font-medium text-ink">No saved queries yet</p>
            <ol className="grid gap-3 sm:grid-cols-3">
              {[
                ['Pick your data', 'Every table pulled from a Google Sheet or database is ready to query.'],
                ['Write and save', 'Use SQL, with :parameters for values the app fills in.'],
                ['Create a key', 'The app calls one URL with that key. It gets this query’s result and nothing else.'],
              ].map(([title, text], i) => (
                <li key={title} className="grid content-start gap-1 rounded-md border border-line p-4">
                  <span className="font-mono text-[12px] text-muted">Step {i + 1}</span>
                  <span className="text-[14px] font-medium text-ink">{title}</span>
                  <span className="text-[13px] text-muted">{text}</span>
                </li>
              ))}
            </ol>
            {isAdmin && (
              <div>
                <Button variant="advance" onClick={() => navigate('/queries/new')}>
                  <Plus />
                  New query
                </Button>
              </div>
            )}
          </CardBody>
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <Table>
            <thead>
              <tr>
                <TableHead>Query</TableHead>
                <TableHead>App fills in</TableHead>
                <TableHead className="text-right">Keys</TableHead>
                <TableHead>Last called</TableHead>
                <TableHead>Last changed</TableHead>
                <TableHead />
              </tr>
            </thead>
            <tbody>
              {queries.data.map((q) => (
                <TableRow key={q.code} className="cursor-pointer" onClick={() => navigate(`/queries/${q.code}`)}>
                  <TableCell>
                    <span className="grid gap-0.5">
                      <span className="font-medium text-ink">{q.name}</span>
                      <span className="text-[12px] text-muted">{q.description || <span className="font-mono">{q.code}</span>}</span>
                    </span>
                  </TableCell>
                  <TableCell className="text-[13px] text-muted">{q.params.length ? q.params.map((p) => p.name).join(', ') : 'Nothing'}</TableCell>
                  <TableCell className="text-right font-mono tabular">{q.live_keys}</TableCell>
                  <TableCell className="text-[13px] whitespace-nowrap text-muted">{q.last_used_at ? relative(q.last_used_at) : 'Never'}</TableCell>
                  <TableCell className="text-[13px] whitespace-nowrap text-muted">
                    {relative(q.updated_at)} by {who(q.updated_by)}
                  </TableCell>
                  <TableCell className="text-right">
                    {q.disabled ? <span className="pill pill-slate">Off</span> : <ChevronRight className="ml-auto size-4 text-muted" />}
                  </TableCell>
                </TableRow>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
    </div>
  );
}

// --------------------------------------------------------------- query page

interface ParamState {
  type: ParamType;
  sample: string;
}

const guessType = (name: string): ParamType => (/date|_from|_to|since|until/.test(name) ? 'date' : /count|qty|num|year|limit/.test(name) ? 'integer' : 'text');

export function QueryPage({ code }: { code: string | null }) {
  const { api, isAdmin, navigate } = useApp();
  const tables = useLoad(() => api.queryTables(), [api]);
  const saved = useLoad(() => (code ? api.savedQuery(code) : Promise.resolve(null)), [api, code]);

  if (code && saved.error) return <ErrorNote error={saved.error} />;
  if (code && !saved.data) return <Loading />;
  return (
    <Workspace
      key={saved.data?.updated_at ?? 'new'}
      initial={saved.data ?? null}
      tables={tables.data ?? null}
      tablesError={tables.error}
      isAdmin={isAdmin}
      onSaved={(c, isNew) => (isNew ? navigate(`/queries/${c}`) : saved.reload())}
      onBack={() => navigate('/queries')}
      api={api}
      onReloadTables={tables.reload}
    />
  );
}

type Saved = Awaited<ReturnType<ReturnType<typeof useApp>['api']['savedQuery']>>;

function Workspace({
  initial,
  tables,
  tablesError,
  isAdmin,
  onSaved,
  onBack,
  api,
  onReloadTables,
}: {
  initial: Saved | null;
  tables: QueryTable[] | null;
  tablesError: unknown;
  isAdmin: boolean;
  onSaved: (code: string, isNew: boolean) => void;
  onBack: () => void;
  api: ReturnType<typeof useApp>['api'];
  onReloadTables: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [sql, setSql] = useState(initial?.sql_text ?? '');
  const [params, setParams] = useState<Record<string, ParamState>>(() =>
    Object.fromEntries((initial?.params ?? []).map((p) => [p.name, { type: p.type as ParamType, sample: '' }])),
  );
  const [result, setResult] = useState<(SqlResult & { params: unknown }) | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<'run' | 'save' | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  let detected: string[] = [];
  let parseProblem: string | null = null;
  try {
    detected = detectParams(sql);
  } catch (e) {
    parseProblem = e instanceof Error ? e.message : 'Cannot read the query';
  }
  const paramList = detected.map((n) => ({ name: n, type: params[n]?.type ?? guessType(n), sample: params[n]?.sample ?? '' }));
  const dirty = !initial || name !== initial.name || description !== initial.description || sql.trim() !== initial.sql_text.trim();

  const insert = (text: string) => {
    const el = editor.current;
    if (!el) return setSql((s) => s + text);
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next = sql.slice(0, start) + text + sql.slice(end);
    setSql(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + text.length, start + text.length);
    });
  };
  const useTable = (t: QueryTable) => {
    if (sql.trim() === '') {
      setSql(`SELECT ${t.columns.map((c) => c.name).join(',\n       ')}\nFROM ${t.sql_name}\nLIMIT 100`);
      if (!name) setName(t.label);
    } else insert(t.sql_name);
  };

  const run = () => {
    setBusy('run');
    setError(null);
    api
      .runQuery({ sql, params: paramList })
      .then(setResult, (e: unknown) => {
        setResult(null);
        setError(e);
      })
      .finally(() => setBusy(null));
  };
  const save = () => {
    setBusy('save');
    setError(null);
    const body = { name: name.trim(), description: description.trim(), sql, params: paramList };
    (initial ? api.updateQuery(initial.code, body) : api.createQuery(body)).then(
      (q) => onSaved(q.code, !initial),
      setError,
    ).finally(() => setBusy(null));
  };
  const fields = error instanceof ApiError ? error.fields : {};

  return (
    <div className="grid gap-6">
      <div>
        <Button variant="ghost" size="sm" className="-ml-3" onClick={onBack}>
          <ArrowLeft />
          Queries
        </Button>
      </div>

      <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)] lg:items-start">
        <TableBrowser tables={tables} error={tablesError} onTable={useTable} onColumn={(c) => insert(c)} onReload={onReloadTables} isAdmin={isAdmin} />

        <div className="grid min-w-0 gap-6">
          <Card>
            <CardBody className="grid grid-cols-1 gap-4">
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                <div className="grid gap-2">
                  <Input
                    aria-label="Query name"
                    placeholder="Name this query, e.g. PO lines by vendor"
                    value={name}
                    disabled={!isAdmin}
                    onChange={(e) => setName(e.target.value)}
                    className="h-11 text-[16px] font-medium"
                  />
                  <Input
                    aria-label="Description"
                    placeholder="What it is for (optional)"
                    value={description}
                    disabled={!isAdmin}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                  {(fields['name'] || fields['code']) && <p className="text-[12px] text-red">{fields['name'] ?? fields['code']}</p>}
                </div>
                {isAdmin && (
                  <Button variant="commit" disabled={busy !== null || !dirty || !name.trim() || !sql.trim()} onClick={save}>
                    {initial ? (dirty ? 'Save changes' : 'Saved') : 'Save query'}
                  </Button>
                )}
              </div>

              <div className="grid gap-2">
                <Textarea
                  ref={editor}
                  aria-label="SQL"
                  spellCheck={false}
                  readOnly={!isAdmin}
                  value={sql}
                  placeholder={'Pick a table on the left to start, or type SQL.\nUse :name for values the app fills in, e.g. WHERE po_date >= :from_date'}
                  onChange={(e) => setSql(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      if (isAdmin && sql.trim()) run();
                    }
                  }}
                  className="min-h-56 font-mono text-[13px] leading-6"
                />
                {(parseProblem || fields['sql']) && <p className="text-[12px] text-red">{parseProblem ?? fields['sql']}</p>}
              </div>

              {paramList.length > 0 && (
                <div className="grid gap-2">
                  <p className="text-[13px] font-medium text-ink">Values the app fills in</p>
                  <div className="grid gap-2">
                    {paramList.map((p) => (
                      <div key={p.name} className="grid items-center gap-2 sm:grid-cols-[160px_200px_minmax(0,1fr)]">
                        <span className="font-mono text-[13px] text-ink">:{p.name}</span>
                        <Select
                          value={p.type}
                          disabled={!isAdmin}
                          onValueChange={(v) => setParams((all) => ({ ...all, [p.name]: { type: v as ParamType, sample: all[p.name]?.sample ?? '' } }))}
                        >
                          <SelectTrigger aria-label={`Type of ${p.name}`} className="h-9 w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {PARAM_TYPES.map((t) => (
                              <SelectItem key={t} value={t}>
                                {TYPE_LABEL[t]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Input
                          aria-label={`Test value for ${p.name}`}
                          placeholder="Test value"
                          value={p.sample}
                          disabled={!isAdmin}
                          onChange={(e) => setParams((all) => ({ ...all, [p.name]: { type: all[p.name]?.type ?? p.type, sample: e.target.value } }))}
                          className="h-9 font-mono text-[13px]"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                {isAdmin && (
                  <Button variant="advance" disabled={busy !== null || !sql.trim() || Boolean(parseProblem)} onClick={run}>
                    <Play />
                    {busy === 'run' ? 'Running' : 'Run'}
                    <span className="font-mono text-[11px] opacity-70">Ctrl+Enter</span>
                  </Button>
                )}
                <p className="text-[12px] text-muted">
                  Read-only. Runs for up to 10 seconds and shows the first 500 rows here; the API pages through everything.
                </p>
              </div>
            </CardBody>
          </Card>

          {error !== null && !(error instanceof ApiError && Object.keys(error.fields).length) && <ErrorNote error={error} />}
          {result && (
            <ResultTable
              columns={result.columns}
              rows={result.rows}
              caption={`${result.rows.length.toLocaleString('en-US')}${result.truncated ? '+' : ''} rows in ${result.ms} ms`}
            />
          )}

          {initial && <ApiAccess query={initial} sampleParams={paramList} />}
          {!initial && (
            <Card>
              <CardBody className="flex items-center gap-3 text-[13px] text-muted">
                <KeyRound className="size-4 shrink-0" />
                Save the query to create an API key for it.
              </CardBody>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function TableBrowser({
  tables,
  error,
  onTable,
  onColumn,
  onReload,
  isAdmin,
}: {
  tables: QueryTable[] | null;
  error: unknown;
  onTable: (t: QueryTable) => void;
  onColumn: (c: string) => void;
  onReload: () => void;
  isAdmin: boolean;
}) {
  const { api } = useApp();
  const [pulling, setPulling] = useState<string | null>(null);
  const [pullError, setPullError] = useState<unknown>(null);
  /** Start a pull for a table that is not ready, then check back until it is. */
  const pullNow = (t: QueryTable) => {
    if (!t.connector_id) return;
    setPulling(t.sql_name);
    setPullError(null);
    api.runConnector(t.connector_id).then(
      () => {
        let tries = 0;
        const tick = setInterval(() => {
          tries++;
          onReload();
          if (tries >= 20) {
            clearInterval(tick);
            setPulling(null);
          }
        }, 3000);
        setTimeout(() => (clearInterval(tick), setPulling(null)), 61_000);
      },
      (e: unknown) => {
        setPulling(null);
        setPullError(e);
      },
    );
  };
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const shown = useMemo(
    () =>
      (tables ?? []).filter((t) => {
        const f = filter.trim().toLowerCase();
        return !f || t.label.toLowerCase().includes(f) || t.source.toLowerCase().includes(f) || t.columns.some((c) => c.name.includes(f));
      }),
    [tables, filter],
  );
  return (
    <Card className="overflow-hidden lg:sticky lg:top-6">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2">
          <Table2 className="size-4 text-muted" />
          Tables
        </CardTitle>
      </CardHeader>
      <div className="px-4 pb-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
          <Input aria-label="Find a table or column" placeholder="Find a table or column" value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9 pl-9" />
        </div>
      </div>
      <div className="max-h-[60vh] overflow-y-auto border-t border-line">
        {error ? (
          <div className="p-4">
            <ErrorNote error={error} />
          </div>
        ) : !tables ? (
          <div className="p-4">
            <Loading />
          </div>
        ) : shown.length === 0 ? (
          <p className="p-4 text-[13px] text-muted">
            {tables.length === 0 ? 'Nothing pulled yet. Connect a Google Sheet or database on an app’s Data pull tab, then Run now.' : 'No match.'}
          </p>
        ) : (
          <ul>
            {shown.map((t) =>
              !t.ready ? (
                <li key={t.sql_name} className="grid gap-2 border-b border-line px-4 py-3 last:border-b-0">
                  <span className="grid">
                    <span className="truncate text-[14px] font-medium text-muted">{t.label}</span>
                    <span className="truncate text-[12px] text-muted">{t.source}</span>
                  </span>
                  <span className="text-[12px] text-muted">Not ready yet: it needs one fresh pull before you can query it.</span>
                  {isAdmin && t.connector_id && (
                    <Button size="sm" className="w-fit" disabled={pulling !== null} onClick={() => pullNow(t)}>
                      {pulling === t.sql_name ? 'Pulling… this page updates by itself' : 'Pull now'}
                    </Button>
                  )}
                </li>
              ) : (
              <li key={t.sql_name} className="border-b border-line last:border-b-0">
                <div className="flex items-start gap-2 px-4 py-3">
                  <button
                    type="button"
                    aria-expanded={open === t.sql_name}
                    aria-label={`Show columns of ${t.label}`}
                    onClick={() => setOpen(open === t.sql_name ? null : t.sql_name)}
                    className="mt-0.5 text-muted hover:text-ink"
                  >
                    <ChevronRight className={cn('size-4 transition-transform duration-150', open === t.sql_name && 'rotate-90')} />
                  </button>
                  <button type="button" onClick={() => onTable(t)} className="grid min-w-0 flex-1 text-left" title={`Use ${t.sql_name}`}>
                    <span className="truncate text-[14px] font-medium text-ink">{t.label}</span>
                    <span className="truncate text-[12px] text-muted">
                      {t.source}
                      {t.row_count !== null && ` · ${t.row_count.toLocaleString('en-US')} rows`}
                    </span>
                  </button>
                </div>
                {open === t.sql_name && (
                  <ul className="grid gap-0.5 pb-3 pl-10 pr-4">
                    {t.columns.map((c) => (
                      <li key={c.name}>
                        <button
                          type="button"
                          onClick={() => onColumn(c.name)}
                          className="flex w-full items-center justify-between gap-2 rounded-xs px-2 py-1 text-left hover:bg-hover"
                          title="Insert into the query"
                        >
                          <span className="truncate font-mono text-[12px] text-ink">{c.name}</span>
                          <span className="shrink-0 text-[11px] text-muted">{c.type.replace(/ with(out)? time zone|\(.*\)/g, '')}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
              ),
            )}
          </ul>
        )}
        {pullError !== null && (
          <div className="p-4">
            <ErrorNote error={pullError} />
          </div>
        )}
      </div>
      <p className="border-t border-line px-4 py-3 text-[12px] text-muted">Click a table to start a query; click a column to insert it.</p>
    </Card>
  );
}

// ------------------------------------------------------------- API access

function exampleUrl(code: string, params: { name: string; sample: string }[], withPaging = true) {
  const q = new URLSearchParams();
  for (const p of params) q.set(p.name, p.sample || `<${p.name}>`);
  if (withPaging) q.set('$top', '100');
  const s = q.toString().replace(/%24/g, '$').replace(/%3C/g, '<').replace(/%3E/g, '>');
  return `${dataApiBase()}/v1/queries/${code}${s ? `?${s}` : ''}`;
}

function snippets(url: string, key: string, code: string, params: { name: string; sample: string }[]) {
  const pq = [...params.map((p) => `${p.name}="${p.sample || '...'}"`), '#"$top"="1000"'].join(', ');
  return {
    Postman: `1. New request: method GET, URL:\n   ${url}\n2. Authorization tab -> Auth Type: Bearer Token\n3. Token: ${key}\n   (Do not use Auth Type "API Key": that sends the key under a different header name.)\n4. Send.`,
    curl: `curl -H "Authorization: Bearer ${key}" \\\n  "${url}"`,
    javascript: `const res = await fetch("${url}", {\n  headers: { Authorization: "Bearer ${key}" },\n});\nconst { columns, rows, next } = await res.json();`,
    python: `import requests\n\nres = requests.get(\n    "${url}",\n    headers={"Authorization": "Bearer ${key}"},\n)\nrows = res.json()["rows"]`,
    'Excel / Power BI': `let\n  Source = Json.Document(Web.Contents("${dataApiBase()}", [\n    RelativePath = "v1/queries/${code}",\n    Query = [${pq}],\n    Headers = [Authorization = "Bearer ${key}"]\n  ])),\n  Rows = Table.FromRecords(Source[rows])\nin\n  Rows`,
  };
}

function CodeBlock({ children, testId, wrap = false }: { children: string; testId?: string; wrap?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative min-w-0">
      <pre
        data-testid={testId}
        className={cn(
          'max-h-64 overflow-auto rounded-sm border border-line bg-card/70 p-3 pr-24 font-mono text-[12px] leading-5 text-ink',
          wrap && 'break-all whitespace-pre-wrap',
        )}
      >
        {children}
      </pre>
      <Button
        size="sm"
        className="absolute top-2 right-2"
        onClick={() => void navigator.clipboard.writeText(children).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
      >
        {copied ? <Check /> : <Copy />}
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

function Snippets({ code, params, apiKey }: { code: string; params: { name: string; sample: string }[]; apiKey: string }) {
  const url = exampleUrl(code, params);
  const s = snippets(url, apiKey, code, params);
  return (
    <Tabs defaultValue="Postman">
      <TabsList>
        {Object.keys(s).map((k) => (
          <TabsTrigger key={k} value={k}>
            {k === 'javascript' ? 'JavaScript' : k === 'python' ? 'Python' : k}
          </TabsTrigger>
        ))}
      </TabsList>
      {Object.entries(s).map(([k, v]) => (
        <TabsContent key={k} value={k} className="min-w-0 pt-3">
          <CodeBlock>{v}</CodeBlock>
        </TabsContent>
      ))}
    </Tabs>
  );
}

function ApiAccess({ query, sampleParams }: { query: Saved; sampleParams: { name: string; sample: string }[] }) {
  const { api, isAdmin } = useApp();
  const keys = useLoad(() => api.keys(query.product_id), [api, query.product_id]);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<NewApiKey | null>(null);
  const [revoking, setRevoking] = useState<ApiKeyMeta | null>(null);
  const [off, setOff] = useState(false);
  const live = (keys.data ?? []).filter((k) => k.status === 'active' || k.status === 'rotating');
  const params = query.params.map((p) => ({ name: p.name, sample: sampleParams.find((s) => s.name === p.name)?.sample ?? '' }));

  return (
    <Card>
      <CardHeader>
        <div className="grid gap-1">
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="size-4 text-muted" />
            API access
            {query.disabled && <span className="pill pill-slate">Off</span>}
          </CardTitle>
          <p className="text-[13px] text-muted">
            Each key can call this query and nothing else. The app sends the values{query.params.length ? ` for ${query.params.map((p) => p.name).join(', ')}` : ''} and gets the result,
            100 rows per page by default (up to 1,000 with $top).
          </p>
        </div>
        {isAdmin && !query.disabled && (
          <Button variant="advance" disabled={live.length >= 2} onClick={() => setCreating(true)}>
            <KeyRound />
            Create API key
          </Button>
        )}
      </CardHeader>
      <CardBody className="grid grid-cols-1 gap-5">
        <div className="grid min-w-0 gap-2">
          <p className="text-[13px] font-medium text-ink">The app calls</p>
          <CodeBlock testId="query-url">{`GET ${exampleUrl(query.code, params)}\nAuthorization: Bearer <this query's key>`}</CodeBlock>
        </div>

        {keys.error ? (
          <ErrorNote error={keys.error} />
        ) : !keys.data ? (
          <Loading />
        ) : (
          <div className="overflow-hidden rounded-md border border-line">
            <Table maxHeight="max-h-72">
              <thead>
                <tr>
                  <TableHead>Key</TableHead>
                  <TableHead>Label</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead>Last used</TableHead>
                  {isAdmin && <TableHead />}
                </tr>
              </thead>
              <tbody>
                {keys.data.length === 0 ? (
                  <TableEmpty colSpan={isAdmin ? 6 : 5}>No keys yet. Create one and give it to the app or dashboard that needs this data.</TableEmpty>
                ) : (
                  keys.data.map((k) => (
                    <TableRow key={k.id}>
                      <TableCell>
                        <PrefixChip prefix={k.prefix} />
                      </TableCell>
                      <TableCell className="text-[13px]">{k.label || <span className="text-muted">—</span>}</TableCell>
                      <TableCell>
                        <KeyStatusPill status={k.status} />
                      </TableCell>
                      <TableCell className="text-[13px] whitespace-nowrap">{fmtDate(k.expires_at)}</TableCell>
                      <TableCell className="text-[13px] whitespace-nowrap text-muted">{lastUsed(k)}</TableCell>
                      {isAdmin && (
                        <TableCell className="text-right">
                          {(k.status === 'active' || k.status === 'rotating') && (
                            <Button size="sm" variant="destructive-outline" onClick={() => setRevoking(k)}>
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
          </div>
        )}

        <details className="group min-w-0">
          <summary className="cursor-pointer text-[13px] font-medium text-ink">How to call it (Postman, curl, JavaScript, Python, Excel / Power BI)</summary>
          <div className="pt-3">
            <Snippets code={query.code} params={params} apiKey="YOUR_KEY" />
          </div>
        </details>

        {isAdmin && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <p className="text-[12px] text-muted">
              {query.disabled ? 'Access is off: every key of this query is refused.' : 'Turning access off refuses every key of this query at once.'}
            </p>
            {query.disabled ? (
              <Button size="sm" onClick={() => void api.setQueryAccess(query.code, true).then(() => window.location.reload())}>
                Turn access on
              </Button>
            ) : (
              <Button size="sm" variant="destructive-outline" onClick={() => setOff(true)}>
                Turn access off
              </Button>
            )}
          </div>
        )}
      </CardBody>

      <GenerateKeyDialog
        productId={query.product_id}
        open={creating}
        onOpenChange={setCreating}
        onCreated={(k) => {
          setCreating(false);
          setCreated(k);
          keys.reload();
        }}
      />
      <KeyReveal apiKey={created} code={query.code} params={params} onDone={() => setCreated(null)} />
      <RevokeKeyDialog apiKey={revoking} onOpenChange={(o) => !o && setRevoking(null)} onRevoked={keys.reload} />
      <TurnOffDialog open={off} code={query.code} onOpenChange={setOff} />
    </Card>
  );
}

/** Show-once (DESIGN 3): the full key with ready-to-paste examples; closing drops it from memory. */
function KeyReveal({ apiKey, code, params, onDone }: { apiKey: NewApiKey | null; code: string; params: { name: string; sample: string }[]; onDone: () => void }) {
  const [stored, setStored] = useState(false);
  const close = () => {
    setStored(false);
    onDone();
  };
  return (
    <Dialog open={apiKey !== null} onOpenChange={(o) => !o && stored && close()}>
      <DialogContent className="max-w-2xl grid-cols-1" hideClose>
        <DialogHeader title="Copy this key now" description="You will not see it again. Give it to the app or dashboard that calls this query." />
        {apiKey && (
          <div className="grid min-w-0 grid-cols-1 gap-4">
            <CodeBlock testId="full-key" wrap>
              {apiKey.key}
            </CodeBlock>
            <Snippets code={code} params={params} apiKey={apiKey.key} />
            <DialogFooter className="items-center justify-between">
              <label className="flex items-center gap-2 text-[13px]">
                <Checkbox id="stored" checked={stored} onCheckedChange={(v) => setStored(v === true)} /> I have stored this key safely
              </label>
              <Button variant="advance" disabled={!stored} onClick={close}>
                Done
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TurnOffDialog({ open, code, onOpenChange }: { open: boolean; code: string; onOpenChange: (o: boolean) => void }) {
  const { api } = useApp();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog open={open} onOpenChange={(o) => (setTyped(''), setError(null), onOpenChange(o))}>
      <DialogContent>
        <DialogHeader title="Turn access off" description="Every key of this query is refused from the next request. You can turn it on again later." />
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            api.setQueryAccess(code, false, typed).then(() => window.location.reload(), setError);
          }}
        >
          <Field label="Type the query code to confirm" htmlFor="off-code" hint={<span className="font-mono">{code}</span>}>
            <Input id="off-code" className="font-mono" value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value.trim())} />
          </Field>
          {error !== null && <ErrorNote error={error} />}
          <DialogFooter>
            <Button type="button" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={typed !== code}>
              Turn access off
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function QueryIcon(): ReactNode {
  return <FileCode2 className="size-4" />;
}
