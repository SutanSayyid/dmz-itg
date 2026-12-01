import type { FastifyInstance } from 'fastify';
import { waitUntil } from '@vercel/functions';

/**
 * Cloud only: wake the internal puller service through its Vercel binding so a
 * queued run starts now. Locally and on-prem the polling worker picks it up.
 */
export function pullerWaker(app: FastifyInstance, puller: { url: string; secret: string } | undefined): () => void {
  return () => {
    if (!puller) return;
    const call = fetch(new URL('internal/drain', puller.url), {
      method: 'POST',
      headers: { 'x-igw-trigger': puller.secret },
    }).then(() => undefined, (err: unknown) => app.log.warn({ reason: err instanceof Error ? err.message : 'unknown' }, 'puller trigger failed'));
    waitUntil(call);
  };
}
