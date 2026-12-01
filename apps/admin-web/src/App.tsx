import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { fetchMe, goToLogin, logout, type Me } from './api';

/** Pages that work without a session. */
const PUBLIC_PATHS = new Set(['/no-access', '/signed-out']);

const NAV = [
  { path: '/', label: 'Overview' },
  { path: '/products', label: 'Products' },
  { path: '/audit', label: 'Audit log' },
] as const;

function usePath(): [string, (to: string) => void] {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const navigate = (to: string) => {
    window.history.pushState(null, '', to);
    setPath(to);
  };
  return [path, navigate];
}

export function App() {
  const [path, navigate] = usePath();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [error, setError] = useState(false);
  const isPublic = PUBLIC_PATHS.has(path);

  useEffect(() => {
    if (isPublic) return;
    fetchMe()
      .then((m) => (m ? setMe(m) : goToLogin()))
      .catch(() => setError(true));
  }, [isPublic]);

  if (path === '/no-access') return <NoAccess />;
  if (path === '/signed-out') return <SignedOut />;
  if (error) return <Centered title="The admin service is not responding">Try again in a moment.</Centered>;
  if (!me) return <Centered title="Signing you in…" />;

  const isAdmin = me.roles.includes('admin');
  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">Integration Gateway</span>
        <nav aria-label="Main">
          {NAV.map((item) => (
            <a
              key={item.path}
              href={item.path}
              aria-current={path === item.path ? 'page' : undefined}
              onClick={(e: MouseEvent) => {
                e.preventDefault();
                navigate(item.path);
              }}
            >
              {item.label}
            </a>
          ))}
        </nav>
        <div className="who">
          <span>{me.user.username}</span>
          <span className={isAdmin ? 'role role-admin' : 'role'}>{isAdmin ? 'Admin' : 'Viewer (read-only)'}</span>
          <button type="button" onClick={() => void logout(me.csrf_token)}>
            Log out
          </button>
        </div>
      </header>
      <main>
        <Page path={path} isAdmin={isAdmin} />
      </main>
    </div>
  );
}

function Page({ path, isAdmin }: { path: string; isAdmin: boolean }) {
  switch (path) {
    case '/':
      return (
        <Section title="Overview">
          <Empty>
            Data API status, key expiry warnings and puller runs will appear here (Phase 5).
          </Empty>
        </Section>
      );
    case '/products':
      return (
        <Section title="Products">
          <Empty>
            No products yet. {isAdmin ? 'Registering products and issuing API keys arrives in Phase 2.' : 'Admins will register products here.'}
          </Empty>
        </Section>
      );
    case '/audit':
      return (
        <Section title="Audit log">
          <Empty>Every admin action and data API call will be listed here, with filters and CSV export (Phase 5).</Empty>
        </Section>
      );
    default:
      return (
        <Section title="Page not found">
          <Empty>Use the menu above.</Empty>
        </Section>
      );
  }
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h1>{title}</h1>
      {children}
    </section>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

function Centered({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="centered">
      <h1>{title}</h1>
      {children && <p>{children}</p>}
    </div>
  );
}

function NoAccess() {
  return (
    <Centered title="No access">
      Your account signed in, but it is not in the <code>igw-admins</code> or <code>igw-viewers</code> group. Ask the
      gateway owner to add you, then <a href="/api/auth/sso-logout">sign out of company login</a> and sign in again.
    </Centered>
  );
}

function SignedOut() {
  return (
    <Centered title="You are signed out">
      <a href="/">Sign in again</a>
    </Centered>
  );
}
