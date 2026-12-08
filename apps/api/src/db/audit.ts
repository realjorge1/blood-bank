/**
 * The audit writer (ADR-0006).
 *
 * Called with the caller's transaction, never on its own. That is the point:
 * an audit entry and the change it records commit together or not at all, so
 * a change cannot exist without its record (FR-AUD-01).
 *
 * Each entry is chained to the previous entry in the same facility:
 *
 *     entry_hash = SHA-256(prev_hash || canonical_json(entry))
 *
 * Position allocation is serialised per facility by a transaction-scoped
 * advisory lock, so the chain has no gaps and no two entries share a
 * position. Removing or altering any entry breaks the chain from that point,
 * which `verifyAuditChain` detects.
 *
 * What is hashed is the record of WHO did WHAT, WHEN and WHY. Request
 * transport details (IP address, user agent) are stored alongside but not
 * hashed: PostgreSQL normalises `inet` on the way in, so the value read back
 * is not byte-identical to the value written, and a chain that failed
 * verification over an address format would be a false alarm about the one
 * table where alarms must be believed.
 */

import { createHash, randomUUID } from 'node:crypto';
import { PHI_KEYS } from '../core/logger.js';
import type { RequestContext } from '../core/request-context.js';
import type { Queryable } from './database.js';
import { canonicalJson } from './idempotency.js';

export type AuditAction =
  | 'create'
  | 'read'
  | 'update'
  | 'delete'
  | 'state_change'
  | 'authorise'
  | 'override'
  | 'print'
  | 'verify';

export interface AuditEntry {
  readonly action: AuditAction;
  /** Dotted business action, e.g. `unit.release`, `donor.defer`. */
  readonly actionName: string;
  readonly entityType: string;
  readonly entityId: string | null;
  /** Human-readable identifier: DIN, unit number, donor number. Never a name. */
  readonly entityLabel?: string | null;
  /** Field-level detail. PHI-bearing keys are redacted before storage. */
  readonly changes?: Record<string, unknown>;
  readonly stateBefore?: string | null;
  readonly stateAfter?: string | null;
  /** Mandatory for overrides, discards, cancellations, recalls (0010 trigger). */
  readonly reason?: string | null;
  readonly reasonCode?: string | null;
}

interface AuditActor {
  readonly userId: string | null;
  readonly displayName: string | null;
  readonly roleKey: string | null;
  readonly audience: 'internal' | 'hospital' | null;
  readonly hospitalId: string | null;
  readonly isSystemGenerated: boolean;
  readonly facilityId: string | null;
  readonly correlationId: string | null;
  readonly sessionId: string | null;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
}

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const REDACTED = '[redacted]';
const PHI = new Set<string>(PHI_KEYS);

/**
 * The audit log records THAT a name changed, never what it was or became
 * (ADR-0006 §5). Applied at every depth, keyed on the same denylist the logger
 * uses, so the two cannot drift apart.
 */
export function redactPhi(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactPhi);
  if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = PHI.has(key) ? REDACTED : redactPhi(inner);
    }
    return out;
  }
  return value;
}

/** A stable 60-bit lock key per facility chain. */
function chainLockKey(facilityId: string | null): string {
  const hex = (facilityId ?? ZERO_UUID).replace(/-/g, '').slice(0, 15);
  return BigInt(`0x${hex}`).toString();
}

interface HashedFields {
  readonly id: string;
  readonly occurredAt: string;
  readonly chainPosition: number;
  readonly facilityId: string | null;
  readonly actorUserId: string | null;
  readonly actorRoleKey: string | null;
  readonly actorAudience: string | null;
  readonly isSystemGenerated: boolean;
  readonly action: string;
  readonly actionName: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly entityLabel: string | null;
  readonly changes: unknown;
  readonly stateBefore: string | null;
  readonly stateAfter: string | null;
  readonly reason: string | null;
  readonly reasonCode: string | null;
  readonly correlationId: string | null;
}

function computeHash(prevHash: Buffer | null, fields: HashedFields): Buffer {
  const hash = createHash('sha256');
  if (prevHash !== null) hash.update(prevHash);
  hash.update(canonicalJson(fields), 'utf8');
  return hash.digest();
}

async function appendAudit(tx: Queryable, actor: AuditActor, entry: AuditEntry): Promise<string> {
  await tx.query('SELECT pg_advisory_xact_lock($1::bigint)', [chainLockKey(actor.facilityId)]);

  const head = await tx.query<{ position: string; entry_hash: Buffer }>(
    `SELECT chain_position::text AS position, entry_hash
       FROM audit_logs
      WHERE COALESCE(facility_id, '${ZERO_UUID}'::uuid) = COALESCE($1::uuid, '${ZERO_UUID}'::uuid)
      ORDER BY chain_position DESC
      LIMIT 1`,
    [actor.facilityId],
  );

  const previous = head.rows[0];
  const fields: HashedFields = {
    id: randomUUID(),
    occurredAt: new Date().toISOString(),
    chainPosition: previous === undefined ? 1 : Number(previous.position) + 1,
    facilityId: actor.facilityId,
    actorUserId: actor.userId,
    actorRoleKey: actor.roleKey,
    actorAudience: actor.audience,
    isSystemGenerated: actor.isSystemGenerated,
    action: entry.action,
    actionName: entry.actionName,
    entityType: entry.entityType,
    entityId: entry.entityId,
    entityLabel: entry.entityLabel ?? null,
    changes: redactPhi(entry.changes ?? {}),
    stateBefore: entry.stateBefore ?? null,
    stateAfter: entry.stateAfter ?? null,
    reason: entry.reason ?? null,
    reasonCode: entry.reasonCode ?? null,
    correlationId: actor.correlationId,
  };

  const prevHash = previous?.entry_hash ?? null;
  const entryHash = computeHash(prevHash, fields);

  await tx.query(
    `INSERT INTO audit_logs
       (id, occurred_at, chain_position, facility_id,
        actor_user_id, actor_display_name, actor_role_key, actor_audience, actor_hospital_id,
        is_system_generated, action, action_name, entity_type, entity_id, entity_label,
        changes, state_before, state_after, reason, reason_code,
        correlation_id, session_id, ip_address, user_agent,
        prev_hash, entry_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::audit_action_kind, $12, $13, $14, $15,
             $16::jsonb, $17, $18, $19, $20, $21, $22, $23::inet, $24, $25, $26)`,
    [
      fields.id,
      fields.occurredAt,
      fields.chainPosition,
      fields.facilityId,
      fields.actorUserId,
      actor.displayName,
      fields.actorRoleKey,
      fields.actorAudience,
      actor.hospitalId,
      fields.isSystemGenerated,
      fields.action,
      fields.actionName,
      fields.entityType,
      fields.entityId,
      fields.entityLabel,
      JSON.stringify(fields.changes),
      fields.stateBefore,
      fields.stateAfter,
      fields.reason,
      fields.reasonCode,
      fields.correlationId,
      actor.sessionId,
      actor.ipAddress,
      actor.userAgent,
      prevHash,
      entryHash,
    ],
  );

  return fields.id;
}

/** Audit an act performed by the person in `ctx`. Call inside their transaction. */
export async function writeAudit(
  tx: Queryable,
  ctx: RequestContext,
  entry: AuditEntry,
): Promise<string> {
  return appendAudit(
    tx,
    {
      userId: ctx.userId,
      displayName: ctx.displayName,
      roleKey: ctx.roleKeys[0] ?? null,
      audience: ctx.audience,
      hospitalId: ctx.hospitalId,
      isSystemGenerated: false,
      facilityId: ctx.facilityId,
      correlationId: ctx.correlationId,
      sessionId: ctx.sessionId,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    },
    {
      ...entry,
      // A reason-requiring act carries the reason from the request unless the
      // caller supplied a more specific one.
      reason: entry.reason ?? ctx.reason,
    },
  );
}

/** Audit a mechanical transition made by a scheduled job (the expiry sweep). */
export async function writeSystemAudit(
  tx: Queryable,
  facilityId: string,
  correlationId: string,
  entry: AuditEntry,
): Promise<string> {
  return appendAudit(
    tx,
    {
      userId: null,
      displayName: 'system',
      roleKey: null,
      audience: null,
      hospitalId: null,
      isSystemGenerated: true,
      facilityId,
      correlationId,
      sessionId: null,
      ipAddress: null,
      userAgent: null,
    },
    entry,
  );
}

export interface ChainVerification {
  readonly ok: boolean;
  readonly checked: number;
  /** The first position whose hash does not follow from the one before. */
  readonly brokenAt: number | null;
}

/**
 * Recompute a facility's chain from the start. Runs inside whatever
 * transaction it is given; the caller decides the scope (`audit:verify`
 * returns only this verdict, never the content — ADR-0006 §4).
 */
export async function verifyAuditChain(
  tx: Queryable,
  facilityId: string | null,
): Promise<ChainVerification> {
  const rows = await tx.query<{
    id: string;
    occurred_at: string;
    chain_position: string;
    facility_id: string | null;
    actor_user_id: string | null;
    actor_role_key: string | null;
    actor_audience: string | null;
    is_system_generated: boolean;
    action: string;
    action_name: string;
    entity_type: string;
    entity_id: string | null;
    entity_label: string | null;
    changes: unknown;
    state_before: string | null;
    state_after: string | null;
    reason: string | null;
    reason_code: string | null;
    correlation_id: string | null;
    prev_hash: Buffer | null;
    entry_hash: Buffer;
  }>(
    `SELECT id, occurred_at, chain_position::text AS chain_position, facility_id,
            actor_user_id, actor_role_key, actor_audience::text AS actor_audience,
            is_system_generated, action::text AS action, action_name, entity_type,
            entity_id, entity_label, changes, state_before, state_after, reason,
            reason_code, correlation_id, prev_hash, entry_hash
       FROM audit_logs
      WHERE COALESCE(facility_id, '${ZERO_UUID}'::uuid) = COALESCE($1::uuid, '${ZERO_UUID}'::uuid)
      ORDER BY chain_position`,
    [facilityId],
  );

  let prevHash: Buffer | null = null;
  let expectedPosition = 1;

  for (const row of rows.rows) {
    const position = Number(row.chain_position);
    const prevMatches =
      (prevHash === null && row.prev_hash === null) ||
      (prevHash !== null && row.prev_hash !== null && prevHash.equals(row.prev_hash));

    const recomputed = computeHash(prevHash, {
      id: row.id,
      occurredAt: row.occurred_at,
      chainPosition: position,
      facilityId: row.facility_id,
      actorUserId: row.actor_user_id,
      actorRoleKey: row.actor_role_key,
      actorAudience: row.actor_audience,
      isSystemGenerated: row.is_system_generated,
      action: row.action,
      actionName: row.action_name,
      entityType: row.entity_type,
      entityId: row.entity_id,
      entityLabel: row.entity_label,
      changes: row.changes,
      stateBefore: row.state_before,
      stateAfter: row.state_after,
      reason: row.reason,
      reasonCode: row.reason_code,
      correlationId: row.correlation_id,
    });

    if (position !== expectedPosition || !prevMatches || !recomputed.equals(row.entry_hash)) {
      return { ok: false, checked: expectedPosition - 1, brokenAt: expectedPosition };
    }

    prevHash = row.entry_hash;
    expectedPosition += 1;
  }

  return { ok: true, checked: rows.rows.length, brokenAt: null };
}
