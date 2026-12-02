import { Telescope, Upload } from 'lucide-react';
import { useState } from 'react';
import type { Dataset, LandingTable } from '@igw/core/schemas';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Checkbox, Field, Input, Label, Textarea } from '@/components/ui/form';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableCell, TableEmpty, TableHead, TableRow } from '@/components/ui/table';
import { ErrorNote, Loading, PageHeader } from '@/components/gateway';
import { ApiError } from '@/lib/api';
import { useApp, useLoad } from '@/lib/app-context';
import { fmtDateTime, relative, who } from '@/lib/format';

export function DatasetsPage() {
  const { api, navigate, isAdmin } = useApp();
  const datasets = useLoad(() => api.datasets(), [api]);
  const [publishing, setPublishing] = useState(false);
  const [unpublish, setUnpublish] = useState<Dataset | null>(null);

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Datasets"
        description="The older way to share data: whole datasets granted to an app. For new work, use Queries & API keys."
        actions={
          isAdmin && (
            <Button variant="advance" onClick={() => setPublishing(true)}>
              <Upload />
              Publish pulled table
            </Button>
          )
        }
      />
      <Card className="overflow-hidden">
        {datasets.error ? (
          <div className="p-4">
            <ErrorNote error={datasets.error} />
          </div>
        ) : !datasets.data ? (
          <div className="p-4">
            <Loading />
          </div>
        ) : (
          <Table>
            <thead>
              <tr>
                <TableHead>Dataset</TableHead>
                <TableHead>Where it comes from</TableHead>
                <TableHead>Columns returned</TableHead>
                <TableHead className="w-0" />
              </tr>
            </thead>
            <tbody>
              {datasets.data.length === 0 ? (
                <TableEmpty colSpan={4}>No datasets yet. Pull a product's tables on its Data pull tab, then publish one here.</TableEmpty>
              ) : (
                datasets.data.map((d) => (
                  <TableRow key={d.name}>
                    <TableCell>
                      <span className="grid gap-0.5">
                        <span className="font-medium text-ink">{d.description || d.name}</span>
                        <span className="font-mono text-[12px] text-muted">{d.name}</span>
                      </span>
                    </TableCell>
                    <TableCell className="text-[13px] whitespace-nowrap">
                      {d.kind === 'published' ? (
                        <span className="grid gap-0.5">
                          <span className="text-ink">Pulled data: {d.source_landing_table?.replace('__', ' → ')}</span>
                          <span className="text-muted">
                            Published by {who(d.created_by)} {relative(d.created_at)}
                          </span>
                        </span>
                      ) : (
                        <span className="text-muted">Sample data (built in)</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        {d.columns.map((c) => (
                          <span key={c} className="rounded-xs border border-line px-1.5 font-mono text-[11px] text-muted">
                            {c}
                          </span>
                        ))}
                      </span>
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <span className="inline-flex gap-2">
                        <Button size="sm" onClick={() => navigate(`/datasets/${encodeURIComponent(d.name)}`)}>
                          <Telescope />
                          Explore
                        </Button>
                        {isAdmin && d.kind === 'published' && (
                          <Button size="sm" variant="destructive-outline" onClick={() => setUnpublish(d)}>
                            Unpublish
                          </Button>
                        )}
                      </span>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </tbody>
          </Table>
        )}
      </Card>
      <p className="text-[13px] text-muted">
        Curated datasets come from a reviewed migration. Published datasets come from data pulled from a product, refreshed on every pull. Grant
        either per product on the product's Datasets tab.
      </p>
      {isAdmin && (
        <PublishDialog
          open={publishing}
          onOpenChange={setPublishing}
          onPublished={(name) => {
            datasets.reload();
            navigate(`/datasets/${encodeURIComponent(name)}`);
          }}
        />
      )}
      {isAdmin && <UnpublishDialog dataset={unpublish} onOpenChange={(o) => !o && setUnpublish(null)} onDone={datasets.reload} />}
    </div>
  );
}

const suggestName = (t: LandingTable) => t.landing_table.replace(/__/g, '_').slice(0, 63);

function PublishDialog({ open, onOpenChange, onPublished }: { open: boolean; onOpenChange: (o: boolean) => void; onPublished: (name: string) => void }) {
  const { api } = useApp();
  const tables = useLoad(() => (open ? api.landingTables() : Promise.resolve([] as LandingTable[])), [api, open]);
  const [tableName, setTableName] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [columns, setColumns] = useState<string[]>([]);
  const [kinds, setKinds] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const table = tables.data?.find((t) => t.landing_table === tableName);
  const fields = error instanceof ApiError ? error.fields : {};

  const reset = () => {
    setTableName('');
    setName('');
    setDescription('');
    setColumns([]);
    setKinds({});
    setError(null);
  };
  const pick = (t: string) => {
    const found = tables.data?.find((x) => x.landing_table === t);
    setTableName(t);
    setColumns([]); // deny by default: nothing is exposed until ticked
    setKinds({});
    if (found && !name) setName(suggestName(found));
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader
          title="Publish a pulled table"
          description="Turn data pulled from a product into a dataset other products can be granted. Only the columns you tick are ever returned."
        />
        {tables.error ? (
          <ErrorNote error={tables.error} />
        ) : !tables.data ? (
          <Loading />
        ) : tables.data.length === 0 ? (
          <p className="text-[14px] text-muted">Nothing has been pulled yet. Set up a product's Data pull tab and run it, then come back.</p>
        ) : (
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              setBusy(true);
              setError(null);
              api
                .publishDataset({
                  name,
                  description: description.trim(),
                  landing_table: tableName,
                  columns,
                  // Only the columns whose type was changed from their own kind.
                  kinds: Object.fromEntries(
                    Object.entries(kinds).filter(([c, k]) => columns.includes(c) && k !== table?.columns.find((x) => x.name === c)?.kind),
                  ) as Record<string, 'text' | 'integer' | 'numeric' | 'date' | 'timestamp' | 'boolean'>,
                })
                .then(
                  (r) => {
                    reset();
                    onOpenChange(false);
                    onPublished(r.name);
                  },
                  setError,
                )
                .finally(() => setBusy(false));
            }}
          >
            <Field label="Pulled table" htmlFor="pub-table" error={fields['landing_table']}>
              <Select value={tableName} onValueChange={pick}>
                <SelectTrigger id="pub-table" className="h-10 w-full font-mono">
                  <SelectValue placeholder="Choose a table" />
                </SelectTrigger>
                <SelectContent>
                  {tables.data.map((t) => (
                    <SelectItem key={t.landing_table} value={t.landing_table}>
                      {t.landing_table}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {table && (
              <p className="-mt-2 text-[12px] text-muted">
                From {table.product_name}, table {table.source_table}: {table.row_count} rows, last pulled {fmtDateTime(table.loaded_at)}.
                {table.published_as.length > 0 && ` Already published as ${table.published_as.join(', ')}.`}
              </p>
            )}
            {table && (
              <fieldset className="grid gap-2">
                <legend className="mb-2 flex w-full items-center justify-between text-[13px] font-medium text-ink">
                  Columns to expose
                  <button
                    type="button"
                    className="text-[12px] font-normal text-on-tint underline-offset-2 hover:underline"
                    onClick={() => {
                      const all = table.columns.filter((c) => c.kind).map((c) => c.name);
                      setColumns(columns.length === all.length ? [] : all);
                    }}
                  >
                    {columns.length === table.columns.filter((c) => c.kind).length ? 'Clear all' : 'Select all'}
                  </button>
                </legend>
                {table.columns.map((c) => {
                  const id = `pub-col-${c.name}`;
                  return (
                    <div key={c.name} className="flex items-center gap-3">
                      <Checkbox
                        id={id}
                        disabled={!c.kind}
                        checked={columns.includes(c.name)}
                        onCheckedChange={(v) => setColumns((all) => (v === true ? [...all, c.name] : all.filter((x) => x !== c.name)))}
                      />
                      <Label htmlFor={id} className="flex flex-1 items-center justify-between gap-3 font-mono text-[13px]">
                        <span className={c.kind ? 'text-ink' : 'text-muted'}>{c.name}</span>
                        {!(columns.includes(c.name) && c.allowed_kinds.length > 1) && (
                          <span className="text-[12px] text-muted">{c.kind ?? `${c.type}: cannot be published`}</span>
                        )}
                      </Label>
                      {columns.includes(c.name) && c.allowed_kinds.length > 1 && (
                        <Select value={kinds[c.name] ?? c.kind ?? 'text'} onValueChange={(v) => setKinds((k) => ({ ...k, [c.name]: v }))}>
                          <SelectTrigger aria-label={`Type of ${c.name}`} className="h-8 w-[120px] font-mono text-[12px]">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {c.allowed_kinds.map((k) => (
                              <SelectItem key={k} value={k}>
                                {k}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  );
                })}
                <p className="text-[12px] text-muted">
                  Leave out anything personal or internal unless every product granted this dataset may see it. Sheet columns arrive as text: pick numeric or
                  date to sum or filter by range. Every pull checks each value fits (dates as yyyy-mm-dd).
                </p>
                {fields['columns'] && (
                  <p className="text-[12px] text-red" role="alert">
                    {fields['columns']}
                  </p>
                )}
              </fieldset>
            )}
            <Field label="Dataset name" htmlFor="pub-name" hint="Becomes the scope read:dataset.<name> and the /v1 path" error={fields['name']}>
              <Input id="pub-name" className="font-mono" value={name} maxLength={63} autoComplete="off" spellCheck={false} onChange={(e) => setName(e.target.value.trim())} />
            </Field>
            <Field label="What it holds" htmlFor="pub-desc" error={fields['description']}>
              <Textarea id="pub-desc" value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
            </Field>
            {error !== null && !(error instanceof ApiError && error.code === 'invalid') && <ErrorNote error={error} />}
            <DialogFooter>
              <Button type="button" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="advance" disabled={busy || !table || columns.length === 0 || !name || !description.trim()}>
                Publish
              </Button>
            </DialogFooter>
            <p className="text-[12px] text-muted">
              Publishing starts a pull so the rows appear within a minute. No product can read it until you grant its scope.
            </p>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function UnpublishDialog({ dataset, onOpenChange, onDone }: { dataset: Dataset | null; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const { api } = useApp();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const close = () => {
    setTyped('');
    setError(null);
    onOpenChange(false);
  };
  return (
    <Dialog open={dataset !== null} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogHeader
          title="Unpublish dataset"
          description="Its rows are deleted and every product loses access at once. The pulled table itself stays in landing."
        />
        {dataset && (
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              setBusy(true);
              api.unpublishDataset(dataset.name, typed).then(
                () => {
                  close();
                  onDone();
                },
                setError,
              ).finally(() => setBusy(false));
            }}
          >
            <Field label="Type the dataset name to confirm" htmlFor="unpub-name" hint={<span className="font-mono">{dataset.name}</span>}>
              <Input id="unpub-name" className="font-mono" value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value.trim())} />
            </Field>
            {error !== null && <ErrorNote error={error} />}
            <DialogFooter>
              <Button type="button" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={typed !== dataset.name || busy}>
                Unpublish
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
