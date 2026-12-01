import type { Pool, PoolClient } from 'pg';

/**
 * One audit_events row (US-09, T5). The table is append-only (S18).
 * `details` must never contain secrets: keys, passwords, tokens, cookies.
 */
export interface AuditEvent {
  actorType: 'admin' | 'key' | 'system';
  actorId: string;
  action: string; // "<area>.<verb>", e.g. "auth.login"
  targetType?: string;
  targetId?: string;
  ip?: string;
  details?: Record<string, unknown>;
}

const ACTION = /^[a-z_]+\.[a-z_]+$/;

export async function writeAudit(db: Pool | PoolClient, e: AuditEvent): Promise<void> {
  if (!ACTION.test(e.action)) throw new Error(`Invalid audit action: ${e.action}`);
  await db.query(
    `INSERT INTO audit_events (actor_type, actor_id, action, target_type, target_id, ip, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [e.actorType, e.actorId, e.action, e.targetType ?? null, e.targetId ?? null, e.ip ?? null, e.details ?? {}],
  );
}
