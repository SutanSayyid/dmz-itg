import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppShell, Centered } from '@/components/shell';
import { Button } from '@/components/ui/button';
import { type GatewayApi, type Me, type Role, goToLogin } from '@/lib/api';
import { AppContext } from '@/lib/app-context';
import { useRoute } from '@/lib/router';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { AuditPage } from '@/pages/audit';
import { DatasetsPage } from '@/pages/datasets';
import { ExplorePage } from '@/pages/explore';
import { QueriesPage, QueryPage } from '@/pages/queries';
import { OverviewPage } from '@/pages/overview';
import { ProductPage } from '@/pages/product';
import { ProductsPage } from '@/pages/products';

const NeonSignInPage = lazy(() => import('@/pages/neon-auth').then((m) => ({ default: m.NeonSignInPage })));
const NeonConsentPage = lazy(() => import('@/pages/neon-auth').then((m) => ({ default: m.NeonConsentPage })));

type DemoControls = { setRole(r: Role): void; role: Role };

export function App({ api }: { api: GatewayApi }) {
  useTheme();
  const [route, navigate] = useRoute();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [roleTick, setRoleTick] = useState(0);
  const isPublic = route.name === 'no-access' || route.name === 'signed-out' || route.name === 'auth-sign-in' || route.name === 'auth-consent';

  useEffect(() => {
    if (isPublic) return;
    api.me().then(
      (m) => (m ? setMe(m) : goToLogin()),
      () => setFailed(true),
    );
  }, [api, isPublic, roleTick]);

  const ctx = useMemo(() => (me ? { api, me, isAdmin: me.roles.includes('admin'), navigate } : null), [api, me, navigate]);

  if (route.name === 'auth-sign-in' || route.name === 'auth-consent') {
    return (
      <Suspense fallback={<Centered title="Loading" />}>{route.name === 'auth-sign-in' ? <NeonSignInPage /> : <NeonConsentPage />}</Suspense>
    );
  }
  if (route.name === 'no-access') {
    return (
      <Centered title="No access">
        <p>
          Your account signed in, but it is not in the <span className="font-mono text-ink">igw-admins</span> or{' '}
          <span className="font-mono text-ink">igw-viewers</span> group.
        </p>
        <p>
          Ask the gateway owner to add you, then <a className="text-ink underline" href="/api/auth/sso-logout">sign out of company login</a> and sign in again.
        </p>
      </Centered>
    );
  }
  if (route.name === 'signed-out') {
    return (
      <Centered title="You are signed out">
        <p>Your gateway session and your company login session have both ended.</p>
        <Button variant="advance" className="w-fit" onClick={() => (window.location.href = '/')}>
          Sign in again
        </Button>
      </Centered>
    );
  }
  if (failed) return <Centered title="The admin service is not responding">Try again in a moment.</Centered>;
  if (!ctx) return <Centered title="Signing you in" />;

  // Build-time flag, so the real bundle drops the banner entirely.
  const demo = import.meta.env.VITE_DEMO === '1' && api.demo ? (api as GatewayApi & DemoControls) : null;
  const banner = demo ? (
    <DemoBanner
      role={demo.role}
      onRole={(r) => {
        demo.setRole(r);
        setRoleTick((t) => t + 1);
      }}
    />
  ) : undefined;

  let page: ReactNode;
  switch (route.name) {
    case 'overview':
      page = <OverviewPage />;
      break;
    case 'products':
      page = <ProductsPage />;
      break;
    case 'product':
      page = <ProductPage key={route.id} id={route.id} tab={route.tab} />;
      break;
    case 'datasets':
      page = <DatasetsPage />;
      break;
    case 'queries':
      page = <QueriesPage />;
      break;
    case 'query':
      page = <QueryPage key={route.code ?? 'new'} code={route.code} />;
      break;
    case 'explore':
      page = <ExplorePage key={route.dataset} name={route.dataset} />;
      break;
    case 'audit':
      page = <AuditPage />;
      break;
    default:
      page = <p className="text-muted">This page does not exist. Use the menu.</p>;
  }

  return (
    <AppContext.Provider value={ctx}>
      <AppShell route={route} banner={banner}>
        {page}
      </AppShell>
    </AppContext.Provider>
  );
}

/** Shown only in the design preview build. */
function DemoBanner({ role, onRole }: { role: Role; onRole: (r: Role) => void }) {
  return (
    <div className="glass sticky top-0 z-40 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-b px-4 py-2 text-[13px] text-ink">
      <span>
        <span className="font-medium">Design preview.</span> <span className="text-muted">Sample data in your browser, not connected to a gateway. Keys shown here work nowhere.</span>
      </span>
      <span className="inline-flex items-center gap-2">
        <span className="text-muted">View as</span>
        <span role="radiogroup" aria-label="View as" className="inline-flex rounded-sm border border-line p-0.5">
          {(['admin', 'viewer'] as const).map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={role === r}
              onClick={() => onRole(r)}
              className={cn('h-7 rounded-xs px-2 text-[12px] transition-colors', role === r ? 'bg-advance-tint font-medium text-on-tint' : 'text-muted hover:text-ink')}
            >
              {r === 'admin' ? 'Admin' : 'Viewer'}
            </button>
          ))}
        </span>
      </span>
    </div>
  );
}
