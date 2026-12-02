import { useEffect, useState } from 'react';

export type Route =
  | { name: 'overview' }
  | { name: 'products' }
  | { name: 'product'; id: string; tab: 'keys' | 'scopes' | 'connector' | 'activity' }
  | { name: 'datasets' }
  | { name: 'explore'; dataset: string }
  | { name: 'queries' }
  | { name: 'query'; code: string | null }
  | { name: 'audit' }
  | { name: 'no-access' }
  | { name: 'signed-out' }
  | { name: 'auth-sign-in' }
  | { name: 'auth-consent' }
  | { name: 'not-found' };

export function parseRoute(path: string): Route {
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'overview' };
  const [head, id, tab] = parts;
  switch (head) {
    case 'products':
      if (!id) return { name: 'products' };
      return { name: 'product', id, tab: tab === 'scopes' || tab === 'activity' || tab === 'keys' ? tab : 'connector' };
    case 'datasets':
      return id ? { name: 'explore', dataset: decodeURIComponent(id) } : { name: 'datasets' };
    case 'audit':
      return { name: 'audit' };
    case 'queries':
      return id ? { name: 'query', code: id === 'new' ? null : decodeURIComponent(id) } : { name: 'queries' };
    case 'no-access':
      return { name: 'no-access' };
    case 'signed-out':
      return { name: 'signed-out' };
    case 'auth':
      return id === 'sign-in' ? { name: 'auth-sign-in' } : id === 'consent' ? { name: 'auth-consent' } : { name: 'not-found' };
    default:
      return { name: 'not-found' };
  }
}

/** Tiny history-API router: enough for six screens, no dependency. */
export function useRoute(): [Route, (to: string) => void] {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const navigate = (to: string) => {
    if (to === window.location.pathname) return;
    window.history.pushState(null, '', to);
    setPath(to);
    window.scrollTo({ top: 0 });
  };
  return [parseRoute(path), navigate];
}
