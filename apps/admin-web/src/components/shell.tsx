import { Dialog as DialogPrimitive } from 'radix-ui';
import { Boxes, Database, FileCode2, LayoutGrid, LogOut, Menu, Moon, ScrollText, Sun, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useApp } from '@/lib/app-context';
import type { Route } from '@/lib/router';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { BrandMark } from './gateway';

const NAV: { group: string; items: { to: string; label: string; icon: typeof Boxes; match: Route['name'][] }[] }[] = [
  {
    group: 'Gateway',
    items: [
      { to: '/', label: 'Overview', icon: LayoutGrid, match: ['overview'] },
      { to: '/queries', label: 'Queries', icon: FileCode2, match: ['queries', 'query'] },
      { to: '/products', label: 'Apps & sources', icon: Boxes, match: ['products', 'product'] },
      { to: '/datasets', label: 'Datasets', icon: Database, match: ['datasets', 'explore'] },
    ],
  },
  {
    group: 'Records',
    items: [{ to: '/audit', label: 'Audit log', icon: ScrollText, match: ['audit'] }],
  },
];

function NavLinks({ route, onNavigate }: { route: Route; onNavigate?: () => void }) {
  const { navigate } = useApp();
  return (
    <nav aria-label="Main" className="grid gap-6">
      {NAV.map((g) => (
        <div key={g.group} className="grid gap-2">
          <p className="label-caps px-2">{g.group}</p>
          <ul className="grid gap-0.5">
            {g.items.map((item) => {
              const active = item.match.includes(route.name);
              return (
                <li key={item.to}>
                  <a
                    href={item.to}
                    aria-current={active ? 'page' : undefined}
                    onClick={(e) => {
                      e.preventDefault();
                      navigate(item.to);
                      onNavigate?.();
                    }}
                    className={cn(
                      'flex h-9 items-center gap-2 rounded-sm px-2 text-[14px] transition-colors duration-150',
                      active
                        ? 'bg-advance-tint font-medium text-on-tint'
                        : 'text-muted hover:bg-hover hover:text-ink',
                    )}
                  >
                    <item.icon className="size-4 stroke-[1.75]" />
                    {item.label}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function SessionCard() {
  const { me, isAdmin, api } = useApp();
  const [theme, toggleTheme] = useTheme();
  return (
    <div className="glass border grid gap-3 rounded-md p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <p className="truncate text-[14px] font-medium text-ink">{me.user.username}</p>
          <p className="text-[12px] text-muted">{isAdmin ? 'Gateway admin' : 'Viewer, read-only'}</p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {theme === 'dark' ? <Sun /> : <Moon />}
        </Button>
      </div>
      <p className="text-[12px] text-muted">Signs out after {me.session.idle_timeout_minutes} min idle</p>
      <Button size="sm" onClick={() => void api.logout()}>
        <LogOut />
        Log out
      </Button>
    </div>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-2 px-2 text-ink">
      <BrandMark />
      <span className="text-[15px] font-semibold tracking-[-0.01em]">Integration Gateway</span>
    </div>
  );
}

export function AppShell({ route, banner, children }: { route: Route; banner?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-h-dvh">
      {banner}
      <div className="mx-auto flex max-w-[1600px] gap-4 p-2 md:p-4">
        {/* Desktop sidebar: frosted, sticky. */}
        <aside className="glass border sticky top-4 hidden h-[calc(100dvh-32px)] w-[248px] shrink-0 flex-col justify-between rounded-lg p-3 md:flex">
          <div className="grid gap-6">
            <div className="pt-1">
              <Brand />
            </div>
            <NavLinks route={route} />
          </div>
          <SessionCard />
        </aside>

        <div className="min-w-0 flex-1">
          {/* Mobile top bar */}
          <div className="glass border sticky top-2 z-30 mb-3 flex h-12 items-center justify-between rounded-md px-2 md:hidden">
            <Brand />
            <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
              <DialogPrimitive.Trigger asChild>
                <Button variant="ghost" size="icon" aria-label="Open menu">
                  <Menu />
                </Button>
              </DialogPrimitive.Trigger>
              <DialogPrimitive.Portal>
                <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-scrim data-[state=open]:animate-in data-[state=open]:fade-in-0" />
                <DialogPrimitive.Content className="glass-strong shadow-floating border fixed inset-y-2 left-2 z-50 flex w-[272px] flex-col justify-between rounded-lg p-3 data-[state=open]:animate-in data-[state=open]:slide-in-from-left-2">
                  <DialogPrimitive.Title className="sr-only">Menu</DialogPrimitive.Title>
                  <DialogPrimitive.Description className="sr-only">Gateway navigation</DialogPrimitive.Description>
                  <div className="grid gap-6">
                    <div className="flex items-center justify-between pt-1">
                      <Brand />
                      <DialogPrimitive.Close asChild>
                        <Button variant="ghost" size="icon-sm" aria-label="Close menu">
                          <X />
                        </Button>
                      </DialogPrimitive.Close>
                    </div>
                    <NavLinks route={route} onNavigate={() => setOpen(false)} />
                  </div>
                  <SessionCard />
                </DialogPrimitive.Content>
              </DialogPrimitive.Portal>
            </DialogPrimitive.Root>
          </div>

          <main className="glass border min-h-[calc(100dvh-32px)] rounded-lg p-4 md:p-8 animate-in fade-in-0 slide-in-from-bottom-1 duration-300">
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}

/** Centered message pages (No access, Signed out, errors). */
export function Centered({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center p-4">
      <div className="glass border grid w-full max-w-md gap-4 rounded-lg p-8">
        <BrandMark className="size-8 text-ink" />
        <h1 className="text-[24px] leading-tight font-semibold text-ink">{title}</h1>
        {children && <div className="grid gap-3 text-[14px] text-muted">{children}</div>}
      </div>
    </div>
  );
}
