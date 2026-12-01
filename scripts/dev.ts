/**
 * Start the apps for local development.  Usage:  npm run dev
 * Admin UI: http://localhost:5173 (proxies /api to admin-api on 127.0.0.1:8001). Data API: http://127.0.0.1:8000.
 * Needs `npm run infra:up` first (Postgres + Keycloak). Ctrl+C stops everything.
 */
import { spawn, type ChildProcess } from 'node:child_process';

const apps = [
  { name: 'admin-api', workspace: '@igw/admin-api' },
  { name: 'admin-web', workspace: '@igw/admin-web' },
  { name: 'data-api', workspace: '@igw/data-api' },
  { name: 'puller', workspace: '@igw/puller' },
];

const children: ChildProcess[] = [];
let stopping = false;

const stop = (code: number) => {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  setTimeout(() => process.exit(code), 500);
};

for (const app of apps) {
  const child = spawn('npm', ['run', 'dev', '-w', app.workspace], { stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = (chunk: Buffer) =>
    chunk
      .toString()
      .split('\n')
      .filter(Boolean)
      .map((line) => `[${app.name}] ${line}`)
      .join('\n') + '\n';
  child.stdout.on('data', (c: Buffer) => process.stdout.write(prefix(c)));
  child.stderr.on('data', (c: Buffer) => process.stderr.write(prefix(c)));
  child.on('exit', (code) => {
    if (!stopping) {
      console.error(`[${app.name}] exited with code ${code ?? 'null'}; stopping the others.`);
      stop(code ?? 1);
    }
  });
  children.push(child);
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
