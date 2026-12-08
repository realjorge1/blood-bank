/**
 * API error contract.
 *
 * Error codes are part of the public API: clients branch on them, so they are
 * append-only. Renaming one is a breaking change.
 *
 * `INVARIANT` codes are the important ones. They mean a safety gate refused the
 * operation, and their message must tell the operator what is wrong and what to
 * do about it — not merely that something failed.
 */

import { z } from 'zod';

export const ERROR_CATEGORIES = [
  'VALIDATION',
  'AUTHENTICATION',
  'AUTHORIZATION',
  'NOT_FOUND',
  'CONFLICT',
  'INVARIANT',
  'RATE_LIMIT',
  'INTERNAL',
] as const;

export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

export const HTTP_STATUS_BY_CATEGORY: Readonly<Record<ErrorCategory, number>> = {
  VALIDATION: 400,
  AUTHENTICATION: 401,
  AUTHORIZATION: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVARIANT: 422,
  RATE_LIMIT: 429,
  INTERNAL: 500,
};

export const ERROR_CODES = {
  // --- Validation ---------------------------------------------------------
  VALIDATION_FAILED: 'VALIDATION',
  MALFORMED_IDENTIFIER: 'VALIDATION',
  SCAN_UNRECOGNISED: 'VALIDATION',
  SCAN_WRONG_TYPE: 'VALIDATION',
  REASON_REQUIRED: 'VALIDATION',

  // --- Authentication -----------------------------------------------------
  CREDENTIALS_INVALID: 'AUTHENTICATION',
  TOKEN_EXPIRED: 'AUTHENTICATION',
  TOKEN_INVALID: 'AUTHENTICATION',
  TOKEN_AUDIENCE_MISMATCH: 'AUTHENTICATION',
  SESSION_REVOKED: 'AUTHENTICATION',
  SESSION_IDLE_TIMEOUT: 'AUTHENTICATION',
  MFA_REQUIRED: 'AUTHENTICATION',
  MFA_INVALID: 'AUTHENTICATION',
  ACCOUNT_LOCKED: 'AUTHENTICATION',
  ACCOUNT_SUSPENDED: 'AUTHENTICATION',
  PASSWORD_CHANGE_REQUIRED: 'AUTHENTICATION',
  REFRESH_TOKEN_REUSED: 'AUTHENTICATION',
  HOSPITAL_NOT_APPROVED: 'AUTHENTICATION',

  // --- Authorization ------------------------------------------------------
  PERMISSION_DENIED: 'AUTHORIZATION',
  FACILITY_SCOPE_VIOLATION: 'AUTHORIZATION',
  HOSPITAL_SCOPE_VIOLATION: 'AUTHORIZATION',
  ELEVATION_REQUIRED: 'AUTHORIZATION',
  CLINICAL_PERMISSION_NOT_ELEVATABLE: 'AUTHORIZATION',
  SERVICE_PRINCIPAL_FORBIDDEN: 'AUTHORIZATION',

  // --- Not found ----------------------------------------------------------
  RESOURCE_NOT_FOUND: 'NOT_FOUND',
  UNIT_NOT_FOUND: 'NOT_FOUND',
  DONOR_NOT_FOUND: 'NOT_FOUND',
  DONATION_NOT_FOUND: 'NOT_FOUND',
  PATIENT_NOT_FOUND: 'NOT_FOUND',
  REQUEST_NOT_FOUND: 'NOT_FOUND',

  // --- Conflict -----------------------------------------------------------
  RESERVATION_CONFLICT: 'CONFLICT',
  OPTIMISTIC_LOCK_FAILED: 'CONFLICT',
  DUPLICATE_IDENTIFIER: 'CONFLICT',
  IDEMPOTENCY_KEY_REUSED: 'CONFLICT',
  IDEMPOTENT_REQUEST_IN_PROGRESS: 'CONFLICT',
  CONCURRENT_MODIFICATION: 'CONFLICT',

  // --- Safety invariants (the ones that matter) ---------------------------
  UNIT_EXPIRED: 'INVARIANT',
  UNIT_NOT_RELEASED: 'INVARIANT',
  UNIT_QUARANTINED: 'INVARIANT',
  UNIT_RECALLED: 'INVARIANT',
  UNIT_ALREADY_ISSUED: 'INVARIANT',
  UNIT_NOT_RESERVED_FOR_PATIENT: 'INVARIANT',
  UNIT_GROUP_NOT_DETERMINED: 'INVARIANT',
  RELEASE_GATE_BLOCKED: 'INVARIANT',
  MANDATORY_TESTS_INCOMPLETE: 'INVARIANT',
  BLOCKING_TEST_RESULT: 'INVARIANT',
  TEST_NOT_VERIFIED: 'INVARIANT',
  GROUP_DISCREPANCY_UNRESOLVED: 'INVARIANT',
  CROSSMATCH_INCOMPATIBLE: 'INVARIANT',
  CROSSMATCH_NOT_VERIFIED: 'INVARIANT',
  CROSSMATCH_MISSING: 'INVARIANT',
  RESERVATION_EXPIRED: 'INVARIANT',
  RESERVATION_NOT_ACTIVE: 'INVARIANT',
  SAME_ACTOR_FORBIDDEN: 'INVARIANT',
  ISSUE_NOT_AUTHORISED: 'INVARIANT',
  EMERGENCY_AUTHORISATION_REQUIRED: 'INVARIANT',
  ILLEGAL_STATE_TRANSITION: 'INVARIANT',
  DONOR_DEFERRED: 'INVARIANT',
  DONATION_INTERVAL_NOT_MET: 'INVARIANT',
  SAMPLE_EXPIRED: 'INVARIANT',
  SAMPLE_REJECTED: 'INVARIANT',
  RETURN_ASSESSMENT_INCOMPLETE: 'INVARIANT',
  COLD_CHAIN_BREACH: 'INVARIANT',
  QUARANTINE_LOCATION_REQUIRED: 'INVARIANT',
  UNIT_PROVENANCE_INCOMPLETE: 'INVARIANT',
  SUPPLIER_NOT_ACTIVE: 'INVARIANT',
  SUPPLIER_DOCUMENTATION_MISSING: 'INVARIANT',
  GROUP_CONFIRMATION_REQUIRED: 'INVARIANT',
  GROUP_CONFIRMATION_DISCREPANT: 'INVARIANT',
  FACILITY_CANNOT_COLLECT: 'INVARIANT',
  FACILITY_CANNOT_RECEIVE: 'INVARIANT',
  HOSPITAL_SUSPENDED: 'INVARIANT',
  PORTAL_USER_LIMIT_REACHED: 'INVARIANT',

  // --- Added with modules M2-M4 (append-only) -------------------------------
  POSSIBLE_DUPLICATE_DONOR: 'CONFLICT',
  RESULT_ALREADY_RECORDED: 'CONFLICT',
  DONOR_CONSENT_MISSING: 'INVARIANT',
  SCREENING_REQUIRED: 'INVARIANT',
  LABEL_MISMATCH: 'INVARIANT',
  AMENDMENT_AFTER_RELEASE: 'INVARIANT',
  EXPIRY_EXTENSION_FORBIDDEN: 'INVARIANT',
  TEMPERATURE_EXCURSION_UNRESOLVED: 'INVARIANT',
  EXCURSION_UNITS_PENDING: 'INVARIANT',
  STORAGE_LOCATION_UNSUITABLE: 'INVARIANT',

  // --- Added with stock counts, FR-INV-08 (append-only) ----------------------
  STOCK_COUNT_ALREADY_OPEN: 'CONFLICT',
  UNIT_ALREADY_COUNTED: 'CONFLICT',
  STOCK_COUNT_NOT_OPEN: 'INVARIANT',
  COUNT_VARIANCE_UNEXPLAINED: 'INVARIANT',

  // --- Rate limit / internal ---------------------------------------------
  RATE_LIMIT_EXCEEDED: 'RATE_LIMIT',
  INTERNAL_ERROR: 'INTERNAL',
  DEPENDENCY_UNAVAILABLE: 'INTERNAL',
} as const satisfies Record<string, ErrorCategory>;

export type ErrorCode = keyof typeof ERROR_CODES;

export function httpStatusForCode(code: ErrorCode): number {
  return HTTP_STATUS_BY_CATEGORY[ERROR_CODES[code]];
}

export function categoryForCode(code: ErrorCode): ErrorCategory {
  return ERROR_CODES[code];
}

/** The wire shape of every error response. */
export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    /**
     * Structured, actionable context. For an invariant violation this carries
     * the specific blocking reasons and the required action, so the operator
     * is told what to do rather than merely that it failed.
     */
    details: z.record(z.unknown()).optional(),
    /** Per-field messages for VALIDATION_FAILED. */
    fieldErrors: z.record(z.array(z.string())).optional(),
    correlationId: z.string(),
    timestamp: z.string().datetime(),
  }),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;
