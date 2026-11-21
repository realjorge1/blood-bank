/**
 * The error hierarchy.
 *
 * One class per category, one mapping to HTTP, one place where PostgreSQL
 * errors are translated. Handlers throw; the error plugin serialises.
 *
 * The important class is `InvariantViolationError`. It means a safety gate
 * refused the operation, and it is constructed with the blocking reasons and
 * the required action so the operator is told what to do — not merely that
 * something failed. An error message at the issue window is read by someone
 * under time pressure with a patient waiting.
 */

import {
  type ErrorCode,
  categoryForCode,
  httpStatusForCode,
  type ErrorCategory,
} from '@haemos/contracts';

export interface AppErrorOptions {
  readonly details?: Record<string, unknown>;
  readonly fieldErrors?: Record<string, string[]>;
  readonly cause?: unknown;
  /** Safe to show the end user. Internal errors set this false. */
  readonly exposeMessage?: boolean;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly category: ErrorCategory;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;
  readonly fieldErrors?: Record<string, string[]>;
  readonly exposeMessage: boolean;

  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.category = categoryForCode(code);
    this.httpStatus = httpStatusForCode(code);
    this.exposeMessage = options.exposeMessage ?? true;
    if (options.details !== undefined) this.details = options.details;
    if (options.fieldErrors !== undefined) this.fieldErrors = options.fieldErrors;
    // Node always provides this; the project targets Node 22 only.
    Error.captureStackTrace(this, new.target);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, options: AppErrorOptions = {}) {
    super('VALIDATION_FAILED', message, options);
  }
}

export class AuthenticationError extends AppError {
  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(code, message, options);
  }
}

export class AuthorizationError extends AppError {
  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(code, message, options);
  }
}

export class NotFoundError extends AppError {
  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(code, message, options);
  }
}

export class ConflictError extends AppError {
  constructor(code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(code, message, options);
  }
}

/**
 * A safety gate refused the operation.
 *
 * `blockingReasons` and `requiredAction` are mandatory because the whole point
 * of this error is to tell a person what is wrong and what to do next.
 */
export class InvariantViolationError extends AppError {
  constructor(
    code: ErrorCode,
    message: string,
    args: {
      readonly blockingReasons: readonly string[];
      readonly requiredAction: string;
      readonly entity?: { type: string; id?: string; label?: string };
      readonly extra?: Record<string, unknown>;
    },
  ) {
    super(code, message, {
      details: {
        blockingReasons: [...args.blockingReasons],
        requiredAction: args.requiredAction,
        ...(args.entity !== undefined ? { entity: args.entity } : {}),
        ...(args.extra ?? {}),
      },
    });
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Too many requests.', options: AppErrorOptions = {}) {
    super('RATE_LIMIT_EXCEEDED', message, options);
  }
}

export class InternalError extends AppError {
  constructor(message: string, options: AppErrorOptions = {}) {
    super('INTERNAL_ERROR', message, { ...options, exposeMessage: false });
  }
}

// ---------------------------------------------------------------------------
// PostgreSQL error translation
//
// The database is the last line of defence for the safety invariants, so when
// it rejects something we must turn its message into the same actionable error
// the application layer would have produced. Named constraints make this
// precise rather than guesswork.
// ---------------------------------------------------------------------------

const PG_UNIQUE_VIOLATION = '23505';
const PG_FOREIGN_KEY_VIOLATION = '23503';
const PG_CHECK_VIOLATION = '23514';
const PG_NOT_NULL_VIOLATION = '23502';
const PG_SERIALIZATION_FAILURE = '40001';
const PG_DEADLOCK_DETECTED = '40P01';
const PG_INSUFFICIENT_PRIVILEGE = '42501';

interface PostgresErrorShape {
  code?: string;
  constraint?: string;
  detail?: string;
  message?: string;
  table?: string;
}

function isPostgresError(error: unknown): error is PostgresErrorShape & Error {
  return error instanceof Error && typeof (error as PostgresErrorShape).code === 'string';
}

/**
 * Constraints whose violation has a specific, actionable meaning. Anything not
 * listed falls back to a generic conflict or invariant error — never to a raw
 * database message, which would leak schema detail to the client.
 */
const CONSTRAINT_MAP: Readonly<
  Record<string, { code: ErrorCode; message: string; action: string }>
> = {
  reservations_one_active_per_unit: {
    code: 'RESERVATION_CONFLICT',
    message: 'This unit was reserved by someone else a moment ago.',
    action: 'Refresh the candidate list and select another unit.',
  },
  issuances_distinct_checker: {
    code: 'SAME_ACTOR_FORBIDDEN',
    message: 'The independent checker must be a different person from the issuing officer.',
    action: 'Ask a second qualified member of staff to perform the check.',
  },
  test_results_distinct_verifier: {
    code: 'SAME_ACTOR_FORBIDDEN',
    message: 'A test result must be verified by someone other than the person who recorded it.',
    action: 'Ask another qualified scientist to verify this result.',
  },
  compatibility_distinct_verifier: {
    code: 'SAME_ACTOR_FORBIDDEN',
    message: 'A crossmatch must be verified by someone other than the person who performed it.',
    action: 'Ask another qualified scientist to verify this crossmatch.',
  },
  unit_discards_distinct_approver: {
    code: 'SAME_ACTOR_FORBIDDEN',
    message: 'A discard must be approved by someone other than the person who requested it.',
    action: 'Refer the discard to the quality officer or blood bank administrator.',
  },
  quality_reviews_distinct_reviewer: {
    code: 'SAME_ACTOR_FORBIDDEN',
    message: 'A quality review cannot be closed by the person whose action triggered it.',
    action: 'Refer the review to another authorised reviewer.',
  },
  blood_units_issuable_requires_release: {
    code: 'UNIT_NOT_RELEASED',
    message: 'This unit has not been released to available stock.',
    action: 'Complete and verify mandatory testing, then request release.',
  },
  blood_units_released_has_group: {
    code: 'UNIT_GROUP_NOT_DETERMINED',
    message: 'A unit cannot be released before its ABO/Rh group is confirmed.',
    action: 'Record and verify the grouping result for this donation.',
  },
  unit_returns_back_to_stock_requires_checks: {
    code: 'RETURN_ASSESSMENT_INCOMPLETE',
    message: 'A returned unit can only rejoin stock after a complete, passing physical assessment.',
    action: 'Record the container, segment and visual inspection results, or discard the unit.',
  },
  donations_din_format: {
    code: 'MALFORMED_IDENTIFIER',
    message: 'The donation identification number is not in the expected format.',
    action: 'Re-scan the donation label.',
  },
  blood_units_number_format: {
    code: 'MALFORMED_IDENTIFIER',
    message: 'The unit identifier is not in the expected format.',
    action: 'Re-scan the unit label.',
  },
};

export function translateDatabaseError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (!isPostgresError(error)) {
    return new InternalError('Unexpected error.', { cause: error });
  }

  const constraint = error.constraint;

  if (constraint !== undefined) {
    const mapped = CONSTRAINT_MAP[constraint];
    if (mapped !== undefined) {
      return new InvariantViolationError(mapped.code, mapped.message, {
        blockingReasons: [constraint],
        requiredAction: mapped.action,
      });
    }
  }

  switch (error.code) {
    case PG_UNIQUE_VIOLATION:
      return new ConflictError(
        'DUPLICATE_IDENTIFIER',
        'A record with that identifier already exists.',
        constraint !== undefined ? { details: { constraint } } : {},
      );

    case PG_FOREIGN_KEY_VIOLATION:
      return new ValidationError(
        'A referenced record does not exist.',
        constraint !== undefined ? { details: { constraint } } : {},
      );

    case PG_NOT_NULL_VIOLATION:
      return new ValidationError('A required value was missing.');

    case PG_CHECK_VIOLATION:
      // A check violation that is not in the map is still a safety rule: the
      // database refused it. Surface it as an invariant violation rather than
      // a 500, because the operator can usually act on it.
      return new InvariantViolationError(
        'ILLEGAL_STATE_TRANSITION',
        'The operation was refused by a data integrity rule.',
        {
          blockingReasons: constraint !== undefined ? [constraint] : ['check_constraint'],
          requiredAction:
            'Review the record and try again. If this persists, report the correlation id to support.',
        },
      );

    case PG_SERIALIZATION_FAILURE:
    case PG_DEADLOCK_DETECTED:
      return new ConflictError(
        'CONCURRENT_MODIFICATION',
        'Another user changed this record at the same time.',
        { details: { retryable: true } },
      );

    case PG_INSUFFICIENT_PRIVILEGE:
      // The runtime role deliberately lacks some privileges (audit rewriting,
      // operational deletes). Reaching this means a code path tried something
      // it must not, so it is logged as a defect rather than shown verbatim.
      return new InternalError('The operation was refused by the database role.', {
        cause: error,
      });

    default:
      return new InternalError('A database error occurred.', { cause: error });
  }
}
