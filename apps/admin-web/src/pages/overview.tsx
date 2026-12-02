import { ArrowRight } from 'lucide-react';
import { Card, CardBody } from '@/components/ui/card';
import { ErrorNote, Loading, PageHeader, PrefixChip, SectionLabel, StatTile } from '@/components/gateway';
import { useApp, useLoad } from '@/lib/app-context';
import { daysFromNow, describeAction, fmtDate, relative, who } from '@/lib/format';

export function OverviewPage() {
  const { api, navigate } = useApp();
  const overview = useLoad(() => api.overview(), [api]);
  const datasets = useLoad(() => api.datasets(), [api]);

  if (overview.error) return <ErrorNote error={overview.error} />;
  const o = overview.data;
  const expiring = o?.expiring_soon ?? [];

  return (
    <div className="grid gap-8">
      <PageHeader title="Overview" description="Who can read which datasets, and which keys need attention" />

      <div className="grid gap-3">
        <SectionLabel>At a glance</SectionLabel>
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatTile label="Products" value={o?.products ?? '–'} note="Registered with the gateway" />
          <StatTile label="Live keys" value={o?.live_keys ?? '–'} note="Active or in a rotation grace period" rule="emerald" />
          <StatTile
            label="Expiring in 14 days"
            value={o ? expiring.length : '–'}
            note={expiring.length ? 'Rotate before they stop working' : 'Nothing due in the next two weeks'}
            rule={expiring.length ? 'amber' : undefined}
          />
          <StatTile label="Datasets" value={datasets.data?.length ?? '–'} note="On the read allowlist" />
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <div className="grid content-start gap-3">
          <SectionLabel>Expiring soon</SectionLabel>
          <Card>
            {!o ? (
              <CardBody>
                <Loading />
              </CardBody>
            ) : expiring.length === 0 ? (
              <CardBody className="text-[13px] text-muted">
                No key expires in the next 14 days. Keys due for rotation will be listed here.
              </CardBody>
            ) : (
              <ul className="divide-y divide-line">
                {expiring.map((k) => (
                  <li key={k.prefix}>
                    <button
                      type="button"
                      onClick={() => navigate(`/products/${k.product_id}`)}
                      className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-hover/70"
                    >
                      <span className="grid gap-1">
                        <span className="text-[14px] font-medium text-ink">{k.product_name}</span>
                        <PrefixChip prefix={k.prefix} className="w-fit" />
                      </span>
                      <span className="grid justify-items-end gap-1 text-right">
                        <span className="font-mono text-[13px] tabular text-ink">{fmtDate(k.expires_at)}</span>
                        <span className={daysFromNow(k.expires_at) < 2 ? 'text-[12px] text-red' : 'text-[12px] text-muted'}>
                          {relative(k.expires_at)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid content-start gap-3">
          <SectionLabel
            action={
              <button type="button" onClick={() => navigate('/audit')} className="inline-flex items-center gap-1 text-[13px] text-muted hover:text-ink">
                Full audit log <ArrowRight className="size-3.5" />
              </button>
            }
          >
            Recent activity
          </SectionLabel>
          <Card>
            {!o ? (
              <CardBody>
                <Loading />
              </CardBody>
            ) : o.recent.length === 0 ? (
              <CardBody className="text-[13px] text-muted">Admin actions will be recorded here as they happen.</CardBody>
            ) : (
              <ol className="divide-y divide-line">
                {o.recent.map((e) => (
                  <li key={e.id} className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 px-4 py-3 text-[14px]">
                    <span className="font-mono text-[12px] leading-5 tabular text-muted">{relative(e.at)}</span>
                    <span className="min-w-0 text-ink">
                      <span className="font-medium">{who(e.actor_id)}</span> <span className="break-words text-muted">{describeAction(e.action, e.details)}</span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
