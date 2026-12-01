import { Telescope } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Table, TableCell, TableEmpty, TableHead, TableRow } from '@/components/ui/table';
import { ErrorNote, Loading, PageHeader } from '@/components/gateway';
import { useApp, useLoad } from '@/lib/app-context';

export function DatasetsPage() {
  const { api, navigate } = useApp();
  const datasets = useLoad(() => api.datasets(), [api]);
  const products = useLoad(() => api.products(), [api]);

  return (
    <div className="grid gap-6">
      <PageHeader
        title="Datasets"
        description="The allowlist. A product can only be granted a dataset listed here, and only these columns are ever returned. Explore one to preview it before issuing a key"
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
                <TableHead>Scope</TableHead>
                <TableHead>What it holds</TableHead>
                <TableHead>Columns returned</TableHead>
                <TableHead className="w-0" />
              </tr>
            </thead>
            <tbody>
              {datasets.data.length === 0 ? (
                <TableEmpty colSpan={4}>No datasets on the allowlist yet. They are added by a reviewed database migration.</TableEmpty>
              ) : (
                datasets.data.map((d) => (
                  <TableRow key={d.name}>
                    <TableCell className="font-mono text-[13px] font-medium whitespace-nowrap">{d.scope}</TableCell>
                    <TableCell className="text-muted">{d.description}</TableCell>
                    <TableCell>
                      <span className="flex flex-wrap gap-1">
                        {d.columns.map((c) => (
                          <span key={c} className="rounded-xs border border-line px-1.5 font-mono text-[11px] text-muted">
                            {c}
                          </span>
                        ))}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" onClick={() => navigate(`/datasets/${encodeURIComponent(d.name)}`)}>
                        <Telescope />
                        Explore
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </tbody>
          </Table>
        )}
      </Card>
      {products.data && (
        <p className="text-[13px] text-muted">
          Datasets are added through a reviewed migration, never from this screen. Grant them per product on the product's Datasets tab.
        </p>
      )}
    </div>
  );
}
