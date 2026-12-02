import type { Connector, ConnectorRun, NewChangeHook, Product, RunStatus } from '@igw/core/schemas';
import { Check, Copy, Play, Radio, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Label, Segmented } from '@/components/ui/form';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableCell, TableEmpty, TableHead, TableRow } from '@/components/ui/table';
import { ErrorNote, Loading, ReadOnlyNote, maskedKey } from '@/components/gateway';
import { ApiError } from '@/lib/api';
import { useApp, useLoad } from '@/lib/app-context';
import { fmtDateTime, relative, who } from '@/lib/format';
import { cn } from '@/lib/utils';

const SCHEDULES = [
  { value: 'manual', label: 'Manual only (Run now)' },
  { value: '15', label: 'Every 15 minutes' },
  { value: '60', label: 'Every hour' },
  { value: '360', label: 'Every 6 hours' },
  { value: '1440', label: 'Every day' },
];

/** Who or what started a run, in words. Older runs recorded an account id instead of a name. */
function startedBy(by: string): string {
  if (by === 'sheet-change') return 'After a sheet edit';
  if (by === 'schedule') return 'On schedule';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(by)) return 'Run now by an admin';
  return `Run now by ${by}`;
}

const RUN_PILL: Record<RunStatus, { tone: string; label: string }> = {
  queued: { tone: 'pill-amber', label: 'Queued' },
  running: { tone: 'pill-amber', label: 'Running' },
  succeeded: { tone: 'pill-emerald', label: 'Succeeded' },
  failed: { tone: 'pill-red', label: 'Failed' },
};

/**
 * US-10: the on-prem puller copies this product's contracted tables into the
 * landing database. Products never push data in (ADR-0005).
 */
export function ConnectorTab({ product }: { product: Product }) {
  const { api, isAdmin } = useApp();
  const conn = useLoad(() => api.connector(product.id), [api, product.id]);
  if (conn.error) return <ErrorNote error={conn.error} />;
  if (conn.loading && conn.data === undefined) return <Loading />;
  const c = conn.data ?? null;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:items-start">
      <div className="grid content-start gap-6">
        <SourcePicker key={c?.id ?? 'new'} product={product} connector={c} onSaved={conn.reload} />
        {c?.kind === 'google_sheet' && <ChangeSignal connector={c} onChanged={conn.reload} />}
      </div>
      {c ? <RunHistory connector={c} /> : (
        <Card>
          <CardBody className="text-[13px] text-muted">
            {isAdmin ? 'Save a connection first. Runs and their results will be listed here.' : 'No data pull is set up for this product yet.'}
          </CardBody>
        </Card>
      )}
    </div>
  );
}

/** Where the data comes from: a product's PostgreSQL database, or a Google Sheet (ADR-0013). */
function SourcePicker({ product, connector, onSaved }: { product: Product; connector: Connector | null; onSaved: () => void }) {
  const { isAdmin } = useApp();
  const [kind, setKind] = useState<'postgres' | 'google_sheet'>(connector?.kind ?? 'postgres');
  return (
    <div className="grid gap-3">
      {(isAdmin || !connector) && (
        <Segmented
          label="Source"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'postgres', label: 'PostgreSQL database' },
            { value: 'google_sheet', label: 'Google Sheet' },
          ]}
        />
      )}
      {kind !== (connector?.kind ?? kind) && (
        <p className="text-[12px] text-muted">Saving replaces the current {connector?.kind === 'google_sheet' ? 'sheet' : 'database'} connection for this product.</p>
      )}
      {kind === 'google_sheet' ? (
        <SheetForm product={product} connector={connector?.kind === 'google_sheet' ? connector : null} onSaved={onSaved} />
      ) : (
        <ConnectorForm product={product} connector={connector?.kind === 'postgres' ? connector : null} onSaved={onSaved} />
      )}
    </div>
  );
}

function SheetForm({ product, connector, onSaved }: { product: Product; connector: Connector | null; onSaved: () => void }) {
  const { api, isAdmin } = useApp();
  const account = useLoad(() => api.serviceAccount(), [api]);
  const [spreadsheet, setSpreadsheet] = useState(connector?.spreadsheet_id ? `https://docs.google.com/spreadsheets/d/${connector.spreadsheet_id}/edit` : '');
  const [tabs, setTabs] = useState((connector?.sheet_tabs ?? []).map((t) => t.tab).join(', '));
  const [schedule, setSchedule] = useState(connector?.schedule_minutes ? String(connector.schedule_minutes) : 'manual');
  const [enabled, setEnabled] = useState(connector?.enabled ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const fields = error instanceof ApiError ? error.fields : {};
  const email = account.data?.email;

  return (
    <Card>
      <CardHeader>
        <div className="grid gap-1">
          <CardTitle>Google Sheet</CardTitle>
          <p className="text-[13px] text-muted">The gateway reads the listed tabs, read-only. Row 1 of each tab holds the column names.</p>
        </div>
      </CardHeader>
      <CardBody>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            setSaved(false);
            api
              .saveConnector(product.id, {
                kind: 'google_sheet',
                spreadsheet: spreadsheet.trim(),
                tabs: tabs.split(',').map((t) => t.trim()).filter(Boolean),
                schedule_minutes: schedule === 'manual' ? null : Number(schedule),
                enabled,
              })
              .then(() => {
                setSaved(true);
                onSaved();
              }, setError)
              .finally(() => setBusy(false));
          }}
        >
          <fieldset disabled={!isAdmin} className="grid gap-4">
            <Field label="Sheet link" htmlFor="s-link" hint="Copy it from the browser's address bar" error={fields['spreadsheet']}>
              <Input id="s-link" value={spreadsheet} placeholder="https://docs.google.com/spreadsheets/d/…" onChange={(e) => setSpreadsheet(e.target.value)} className="font-mono text-[13px]" />
            </Field>
            <Field label="Tabs" htmlFor="s-tabs" hint="Comma-separated, spelled exactly as in the sheet" error={fields['tabs'] ?? fields['tabs.0']}>
              <Input id="s-tabs" value={tabs} placeholder="Sales, Targets" onChange={(e) => setTabs(e.target.value)} />
            </Field>
            <div className="grid gap-2">
              <Label>Fallback schedule</Label>
              <Select value={schedule} onValueChange={setSchedule} disabled={!isAdmin}>
                <SelectTrigger className="h-10 w-full" aria-label="Fallback schedule">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SCHEDULES.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={enabled} onCheckedChange={(v) => setEnabled(v === true)} /> Run on the schedule
            </label>
          </fieldset>
          <p className="flex items-start gap-2 rounded-sm border border-line p-3 text-[12px] text-muted">
            <ShieldCheck className="mt-0.5 size-4 shrink-0" />
            <span>
              Share the sheet as <span className="font-medium text-ink">Viewer</span> with{' '}
              {email ? <span className="font-mono text-ink select-all">{email}</span> : 'the gateway’s Google service account (not configured on this deployment yet)'}. The
              gateway can read only what is shared with that account, and can never edit it.
            </span>
          </p>
          {error !== null && Object.keys(fields).length === 0 && <ErrorNote error={error} />}
          {isAdmin ? (
            <div className="flex items-center justify-end gap-3">
              {saved && <span className="text-[12px] text-muted">Saved</span>}
              <Button type="submit" variant="commit" disabled={busy}>
                Save sheet
              </Button>
            </div>
          ) : (
            <ReadOnlyNote />
          )}
        </form>
      </CardBody>
    </Card>
  );
}

/** The Apps Script the sheet owner pastes in: sends only "changed", never sheet data. */
function appsScript(hook: NewChangeHook): string {
  return `// Integration Gateway: tells the gateway this sheet changed. No sheet data is sent.
const IGW_URL = '${hook.url}';
const IGW_TOKEN = '${hook.token}';

function igwNotify() {
  UrlFetchApp.fetch(IGW_URL, {
    method: 'post',
    contentType: 'application/json',
    payload: '{}',
    headers: { Authorization: 'Bearer ' + IGW_TOKEN },
    muteHttpExceptions: true,
  });
}

// Run once: select igwInstall above, click Run, and allow access.
function igwInstall() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'igwNotify')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('igwNotify').forSpreadsheet(SpreadsheetApp.getActive()).onChange().create();
}
`;
}

function ChangeSignal({ connector, onChanged }: { connector: Connector; onChanged: () => void }) {
  const { api, isAdmin } = useApp();
  const [hook, setHook] = useState<NewChangeHook | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [copied, setCopied] = useState(false);
  const [stored, setStored] = useState(false);
  const close = () => {
    setHook(null); // the token leaves memory with the dialog
    setStored(false);
    setCopied(false);
    onChanged();
  };
  return (
    <Card>
      <CardHeader>
        <div className="grid gap-1">
          <CardTitle>Update on every edit</CardTitle>
          <p className="text-[13px] text-muted">
            A small script in the sheet tells the gateway “something changed”; the gateway then pulls the sheet. Edits made during a pull are picked up by one
            more pull right after.
          </p>
        </div>
      </CardHeader>
      <CardBody className="grid gap-3">
        {connector.hook ? (
          <p className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="pill pill-emerald">
              <Radio className="size-3" /> On
            </span>
            <span className="font-mono text-[12px] text-ink select-none">{maskedKey(connector.hook.prefix)}</span>
            <span className="text-muted">
              by {who(connector.hook.created_by)} {relative(connector.hook.created_at)}
            </span>
          </p>
        ) : (
          <p className="text-[13px] text-muted">Off. The sheet is pulled on the schedule or with Run now.</p>
        )}
        {error !== null && <ErrorNote error={error} />}
        {isAdmin && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={connector.hook ? 'outline' : 'advance'} onClick={() => { setError(null); api.createChangeHook(connector.id).then(setHook, setError); }}>
              {connector.hook ? 'Replace script token' : 'Turn on'}
            </Button>
            {connector.hook && (
              <Button size="sm" variant="destructive-outline" onClick={() => { setError(null); api.revokeChangeHook(connector.id).then(onChanged, setError); }}>
                Turn off
              </Button>
            )}
          </div>
        )}
      </CardBody>
      <Dialog open={hook !== null} onOpenChange={(o) => { if (!o && stored) close(); }}>
        <DialogContent className="max-w-2xl" hideClose>
          <DialogHeader
            title="Paste this script into the sheet"
            description="The token below is shown only now. Anyone who can open the sheet’s script can see it, but it can only ask the gateway to re-read this sheet."
          />
          {hook && (
            <div className="grid gap-4">
              <ol className="grid list-decimal gap-1 pl-5 text-[13px] text-ink">
                <li>In the sheet: Extensions → Apps Script. Replace everything there with the script below and save.</li>
                <li>Pick <span className="font-mono">igwInstall</span> in the function list, click Run, and allow access (it needs to call the gateway).</li>
                <li>Edit a cell: a run “by sheet-change” appears in Runs within seconds.</li>
              </ol>
              <pre className="max-h-72 overflow-auto rounded-sm border border-line bg-card/70 p-3 font-mono text-[12px] leading-5 text-ink" data-testid="apps-script">
                {appsScript(hook)}
              </pre>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-[13px]">
                  <Checkbox checked={stored} onCheckedChange={(v) => setStored(v === true)} /> I have pasted the script into the sheet
                </label>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => void navigator.clipboard.writeText(appsScript(hook)).then(() => setCopied(true))}>
                    {copied ? <Check /> : <Copy />}
                    {copied ? 'Copied' : 'Copy script'}
                  </Button>
                </div>
              </div>
              <DialogFooter>
                <Button variant="advance" disabled={!stored} onClick={close}>
                  Done
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function ConnectorForm({ product, connector, onSaved }: { product: Product; connector: Connector | null; onSaved: () => void }) {
  const { api, isAdmin } = useApp();
  const [host, setHost] = useState(connector?.host ?? '');
  const [port, setPort] = useState(String(connector?.port ?? 5432));
  const [database, setDatabase] = useState(connector?.database ?? '');
  const [username, setUsername] = useState(connector?.username ?? '');
  const [password, setPassword] = useState('');
  const [tables, setTables] = useState((connector?.tables ?? []).join(', '));
  const [schedule, setSchedule] = useState(connector?.schedule_minutes ? String(connector.schedule_minutes) : 'manual');
  const [enabled, setEnabled] = useState(connector?.enabled ?? false);
  const [ssl, setSsl] = useState(connector?.ssl ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const fields = error instanceof ApiError ? error.fields : {};

  return (
    <Card>
      <CardHeader>
        <div className="grid gap-1">
          <CardTitle>PostgreSQL database</CardTitle>
          <p className="text-[13px] text-muted">The gateway connects to this database, read-only, and copies the tables you list. Then you can use them in queries.</p>
        </div>
      </CardHeader>
      <CardBody>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            setSaved(false);
            api
              .saveConnector(product.id, {
                host: host.trim(),
                port: Number(port),
                database: database.trim(),
                username: username.trim(),
                ...(password ? { password } : {}),
                tables: tables.split(',').map((t) => t.trim()).filter(Boolean),
                schedule_minutes: schedule === 'manual' ? null : Number(schedule),
                enabled,
                ssl,
              })
              .then(
                () => {
                  setPassword('');
                  setSaved(true);
                  onSaved();
                },
                setError,
              )
              .finally(() => setBusy(false));
          }}
        >
          <fieldset disabled={!isAdmin} className="grid gap-4">
            <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
              <Field label="Host" htmlFor="c-host" error={fields['host']}>
                <Input id="c-host" value={host} placeholder="db.product.example" onChange={(e) => setHost(e.target.value)} className="font-mono" />
              </Field>
              <Field label="Port" htmlFor="c-port" error={fields['port']}>
                <Input id="c-port" type="number" value={port} onChange={(e) => setPort(e.target.value)} className="font-mono" />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Database" htmlFor="c-db" error={fields['database']}>
                <Input id="c-db" value={database} onChange={(e) => setDatabase(e.target.value)} className="font-mono" />
              </Field>
              <Field label="Read-only user" htmlFor="c-user" error={fields['username']}>
                <Input id="c-user" value={username} autoComplete="off" onChange={(e) => setUsername(e.target.value)} className="font-mono" />
              </Field>
            </div>
            <Field
              label="Password"
              htmlFor="c-pw"
              hint={connector?.password_set ? 'Password set. Leave blank to keep it.' : 'Stored encrypted. It is never shown again.'}
              error={fields['password']}
            >
              <Input id="c-pw" type="password" value={password} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Field label="Tables to copy" htmlFor="c-tables" hint="Comma-separated table names" error={fields['tables'] ?? fields['tables.0']}>
              <Input id="c-tables" value={tables} placeholder="orders" onChange={(e) => setTables(e.target.value)} className="font-mono" />
            </Field>
            <div className="grid gap-2">
              <Label>Schedule</Label>
              <Select value={schedule} onValueChange={setSchedule} disabled={!isAdmin}>
                <SelectTrigger className="h-10 w-full" aria-label="Schedule">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SCHEDULES.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-3">
              <label className="flex items-center gap-2 text-[13px]">
                <Checkbox checked={enabled} onCheckedChange={(v) => setEnabled(v === true)} /> Run on the schedule
              </label>
              <label className="flex items-center gap-2 text-[13px]">
                <Checkbox checked={ssl} onCheckedChange={(v) => setSsl(v === true)} /> Require TLS
              </label>
            </div>
          </fieldset>
          <p className="flex items-start gap-2 rounded-sm border border-line p-3 text-[12px] text-muted">
            <ShieldCheck className="mt-0.5 size-4 shrink-0" />
            Use a database user that can only read. The puller checks this before every run and refuses a user that can write, owns a table, or is a superuser.
          </p>
          {error !== null && Object.keys(fields).length === 0 && <ErrorNote error={error} />}
          {isAdmin ? (
            <div className="flex items-center justify-end gap-3">
              {saved && <span className="text-[12px] text-muted">Saved</span>}
              <Button type="submit" variant="commit" disabled={busy}>
                Save connection
              </Button>
            </div>
          ) : (
            <ReadOnlyNote />
          )}
        </form>
      </CardBody>
    </Card>
  );
}

function RunHistory({ connector }: { connector: Connector }) {
  const { api, isAdmin } = useApp();
  const runs = useLoad(() => api.connectorRuns(connector.id), [api, connector.id]);
  const [error, setError] = useState<unknown>(null);
  const running = (runs.data ?? []).some((r) => r.status === 'running');
  const queued = (runs.data ?? []).some((r) => r.status === 'queued');
  const active = running || queued;

  // Refresh while a run is waiting or in progress; a sheet with change signals on can start a run at any moment.
  const live = connector.kind === 'google_sheet' && connector.hook !== null;
  useEffect(() => {
    if (!active && !live) return;
    const t = setInterval(runs.reload, active ? 3000 : 5000);
    return () => clearInterval(t);
  }, [active, live, runs.reload]);

  return (
    <Card className="overflow-hidden">
      <CardHeader className="pb-3">
        <div className="grid gap-1">
          <CardTitle>Runs</CardTitle>
          <p className="text-[13px] text-muted">
            {[
              connector.kind === 'google_sheet' && connector.hook ? 'On every sheet edit' : null,
              connector.schedule_minutes && connector.enabled ? `every ${connector.schedule_minutes} minutes` : null,
              'Run now',
            ]
              .filter(Boolean)
              .join(', ')}
          </p>
        </div>
        {isAdmin && (
          <Button
            variant="advance"
            disabled={running}
            onClick={() => {
              setError(null);
              api.runConnector(connector.id).then(runs.reload, setError);
            }}
          >
            <Play />
            {running ? 'Run in progress' : queued ? 'Start queued run' : 'Run now'}
          </Button>
        )}
      </CardHeader>
      {error !== null && (
        <div className="px-4 pb-3">
          <ErrorNote error={error} />
        </div>
      )}
      {!runs.data ? (
        <div className="p-4">
          <Loading />
        </div>
      ) : (
        <Table maxHeight="max-h-[420px]">
          <thead>
            <tr>
              <TableHead>Started</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Rows</TableHead>
              <TableHead>Result</TableHead>
            </tr>
          </thead>
          <tbody>
            {runs.data.length === 0 ? (
              <TableEmpty colSpan={4}>No runs yet. Run now copies the tables once; the schedule repeats it.</TableEmpty>
            ) : (
              runs.data.map((r: ConnectorRun) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap">
                    <span className="grid" title={fmtDateTime(r.started_at)}>
                      <span className="text-[13px] text-ink">{relative(r.started_at)}</span>
                      <span className="text-[12px] text-muted">{startedBy(r.requested_by)}</span>
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className={cn('pill', RUN_PILL[r.status].tone)}>{RUN_PILL[r.status].label}</span>
                  </TableCell>
                  <TableCell className="text-right font-mono tabular">{r.status === 'succeeded' ? Number(r.rows_copied).toLocaleString('en-US') : '—'}</TableCell>
                  <TableCell className="text-[13px]">
                    {r.status === 'failed' ? (
                      <span className="text-red">{r.error_message}</span>
                    ) : r.status === 'succeeded' ? (
                      <span className="font-mono text-[12px] text-muted">{r.tables_copied.map((t) => t.landing_table).join(', ')}</span>
                    ) : (
                      <span className="text-muted">{r.status === 'queued' ? 'Waiting for the puller' : 'Copying'}</span>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </tbody>
        </Table>
      )}
    </Card>
  );
}
