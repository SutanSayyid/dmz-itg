/**
 * The puller worker (on-prem side, ADR-0005): outbound connections only.
 *   npm run puller          keep polling (every PULLER_POLL_SECONDS, default 15)
 *   npm run puller:once     process every queued/scheduled run, then exit
 * It reads connectors as igw_puller_app and writes the landing database.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { z } from 'zod';
import { databaseUrl, describeDbUrl, parseEncryptionKey, pgConfig, withCredentials } from '@igw/core';
import { createSheetsReader } from './google';
import { claimNextRun, executeRun, type PullerDeps } from './run';

const envFile = path.resolve(import.meta.dirname, '../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = z
  .object({
    PULLER_DB_PASSWORD: z.string().min(24),
    CONNECTOR_ENCRYPTION_KEY: z.string().min(1),
    GOOGLE_SERVICE_ACCOUNT_JSON: z.string().min(2).optional(),
    PULLER_POLL_SECONDS: z.coerce.number().int().min(5).max(3600).default(15),
  })
  .parse(process.env);

const gatewayUrl = withCredentials(databaseUrl('gateway', 'direct'), 'igw_puller_app', env.PULLER_DB_PASSWORD);
const landingUrl = databaseUrl('landing', 'direct');
const deps: PullerDeps = {
  gateway: new pg.Pool({ ...pgConfig(gatewayUrl), max: 2 }),
  landing: new pg.Pool({ ...pgConfig(landingUrl), max: 2 }),
  encryptionKey: parseEncryptionKey(env.CONNECTOR_ENCRYPTION_KEY),
  // Google Sheet connectors (ADR-0013): read-only service account, only if configured.
  ...(env.GOOGLE_SERVICE_ACCOUNT_JSON ? { sheets: createSheetsReader(env.GOOGLE_SERVICE_ACCOUNT_JSON) } : {}),
  log: (m) => console.log(`[puller] ${m}`),
};
console.log(`[puller] gateway ${describeDbUrl(gatewayUrl)}, landing ${describeDbUrl(landingUrl)}`);

async function drain(): Promise<number> {
  let n = 0;
  for (let claimed = await claimNextRun(deps.gateway); claimed; claimed = await claimNextRun(deps.gateway)) {
    await executeRun(deps, claimed.runId, claimed.connectorId);
    n++;
  }
  return n;
}

let stopping = false;
const stop = async () => {
  stopping = true;
  await deps.gateway.end();
  await deps.landing.end();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

if (process.argv.includes('--once')) {
  const n = await drain();
  console.log(`[puller] processed ${n} run(s)`);
  await stop();
} else {
  console.log(`[puller] polling every ${env.PULLER_POLL_SECONDS}s`);
  while (!stopping) {
    await drain().catch((err: unknown) => console.error(`[puller] poll failed: ${err instanceof Error ? err.message : String(err)}`));
    await new Promise((r) => setTimeout(r, env.PULLER_POLL_SECONDS * 1000));
  }
}
