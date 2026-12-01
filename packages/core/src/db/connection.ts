/**
 * Describe a Postgres URL for logs without ever including the password,
 * user name or query string (Neon URLs carry options there).
 */
export function describeDbUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.hostname}${u.port ? `:${u.port}` : ''}${u.pathname}`;
  } catch {
    return '<unparseable database URL>';
  }
}

/** Database name from a Postgres URL, or undefined if it cannot be parsed. */
export function databaseName(url: string): string | undefined {
  try {
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
    return name || undefined;
  } catch {
    return undefined;
  }
}
