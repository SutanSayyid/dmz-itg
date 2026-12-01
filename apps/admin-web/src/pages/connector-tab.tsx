import type { Connector, ConnectorRun, Product, RunStatus } from '@igw/core/schemas';
import { Play, ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox, Field, Input, Label } from '@/components/ui/form';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableCell, TableEmpty, TableHead, TableRow } from '@/components/ui/table';
import { ErrorNote, Loading, ReadOnlyNote } from '@/components/gateway';
import { ApiError } from '@/lib/api';
import { useApp, useLoad } from '@/lib/app-context';
import { fmtDateTime, relative } from '@/lib/format';
import { cn } from '@/lib/utils';

const SCHEDULES = [
  { value: 'manual', label: 'Manual only (Run now)' },
  { value: '15', label: 'Every 15 minutes' },
  { value: '60', label: 'Every hour' },
  { value: '360', label: 'Every 6 hours' },
  { value: '1440', label: 'Every day' },
];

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
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <ConnectorForm product={product} connector={c} onSaved={conn.reload} />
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
          <CardTitle>Product database</CardTitle>
          <p className="text-[13px] text-muted">The gateway connects out to this database and copies the listed tables into landing.</p>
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
              hint={connector ? 'Password set. Leave blank to keep it.' : 'Stored encrypted. It is never shown again.'}
              error={fields['password']}
            >
              <Input id="c-pw" type="password" value={password} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
            </Field>
            <Field label="Contracted tables" htmlFor="c-tables" hint="Comma-separated, from the product's data contract" error={fields['tables'] ?? fields['tables.0']}>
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
  const active = (runs.data ?? []).some((r) => r.status === 'queued' || r.status === 'running');

  // Refresh while a run is waiting for the puller or in progress.
  useEffect(() => {
    if (!active) return;
    const t = setInterval(runs.reload, 3000);
    return () => clearInterval(t);
  }, [active, runs.reload]);

  return (
    <Card className="overflow-hidden">
      <CardHeader className="pb-3">
        <div className="grid gap-1">
          <CardTitle>Runs</CardTitle>
          <p className="text-[13px] text-muted">
            {connector.schedule_minutes && connector.enabled ? `Every ${connector.schedule_minutes} minutes, plus Run now` : 'Manual. Use Run now'}
          </p>
        </div>
        {isAdmin && (
          <Button
            variant="advance"
            disabled={active}
            onClick={() => {
              setError(null);
              api.runConnector(connector.id).then(runs.reload, setError);
            }}
          >
            <Play />
            {active ? 'Run in progress' : 'Run now'}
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
                  <TableCell>
                    <span className="grid">
                      <span className="font-mono text-[13px] tabular">{fmtDateTime(r.started_at)}</span>
                      <span className="text-[12px] text-muted">by {r.requested_by} · {relative(r.started_at)}</span>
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
