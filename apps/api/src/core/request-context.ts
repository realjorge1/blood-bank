/**
 * The request context.
 *
 * Built once, after authentication, and threaded through every layer. Nothing
 * below the HTTP boundary reads `request` directly — services and repositories
 * take a context. That is what makes the domain layer testable without a
 * server, and it is also what makes facility scoping impossible to forget:
 * a repository function that needs a facility takes a context that always has
 * one.
 */

import type { UserAudience } from '@haemos/contracts';
import type { IdempotencyClaim } from '../db/idempotency.js';

export interface RequestContext {
  /** Correlates logs, audit entries and ledger rows for one request. */
  readonly correlationId: string;

  readonly userId: string;
  readonly displayName: string;
  readonly audience: UserAudience;
  readonly sessionId: string;

  /**
   * The active facility. Null only for a global principal (system_admin) that
   * has not selected one; any facility-scoped operation requires it and the
   * accessor below enforces that rather than letting a null reach SQL.
   */
  readonly facilityId: string | null;

  /** Set for hospital principals only. */
  readonly hospitalId: string | null;

  readonly roleKeys: readonly string[];
  readonly permissions: ReadonlySet<string>;
  readonly mfaSatisfied: boolean;

  /** True when this request was granted a cross-facility read. */
  readonly crossFacility: boolean;

  readonly ipAddress: string | null;
  readonly userAgent: string | null;
  readonly requestedAt: Date;

  /** Reason supplied by the caller for a reason-requiring action. */
  readonly reason: string | null;

  /**
   * Present when a mutating request carried an Idempotency-Key. Set by the
   * route helper, consumed by `withTransaction`, which claims it in the same
   * transaction as the change.
   */
  readonly idempotency?: IdempotencyClaim;
}

export class MissingFacilityScopeError extends Error {
  constructor() {
    super(
      'this operation requires an active facility, but the request context has none; ' +
        'the caller must select a facility before performing facility-scoped work',
    );
    this.name = 'MissingFacilityScopeError';
  }
}

/**
 * Facility id for a facility-scoped operation.
 *
 * Throws rather than returning null. A null facility reaching a query would
 * either return nothing (confusing) or, with a careless query, everything
 * (dangerous), so it fails loudly here instead.
 */
export function requireFacility(ctx: RequestContext): string {
  if (ctx.facilityId === null) throw new MissingFacilityScopeError();
  return ctx.facilityId;
}

export function requireHospital(ctx: RequestContext): string {
  if (ctx.hospitalId === null) {
    throw new Error('this operation requires a hospital principal');
  }
  return ctx.hospitalId;
}

export function hasPermission(ctx: RequestContext, permission: string): boolean {
  return ctx.permissions.has(permission);
}

/**
 * The PostgreSQL session variables that drive row-level security
 * (migration 0009). Applied at the start of every transaction.
 *
 * `set_config(..., true)` makes each setting transaction-local, so a pooled
 * connection cannot carry one request's facility into the next.
 */
export function sessionSettings(ctx: RequestContext): Array<[string, string]> {
  return [
    ['app.current_user_id', ctx.userId],
    ['app.current_audience', ctx.audience],
    ['app.current_facility_id', ctx.facilityId ?? ''],
    ['app.current_hospital_id', ctx.hospitalId ?? ''],
    ['app.cross_facility', ctx.crossFacility ? 'on' : 'off'],
  ];
}

/** Test helper: a context with sensible defaults. */
export function makeTestContext(overrides: Partial<RequestContext> = {}): RequestContext {
  return {
    correlationId: '01JTESTCORRELATIONID000000',
    userId: '00000000-0000-0000-0000-0000000000a1',
    displayName: 'Test User',
    audience: 'internal',
    sessionId: '00000000-0000-0000-0000-0000000000s1',
    facilityId: '00000000-0000-0000-0000-0000000000f1',
    hospitalId: null,
    roleKeys: [],
    permissions: new Set<string>(),
    mfaSatisfied: true,
    crossFacility: false,
    ipAddress: '127.0.0.1',
    userAgent: 'vitest',
    requestedAt: new Date('2026-11-21T09:00:00.000Z'),
    reason: null,
    ...overrides,
  };
}
