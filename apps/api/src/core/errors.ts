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

  // --- Unit provenance (ADR-0009, migration 0011) -------------------------
  blood_units_provenance_arc: {
    code: 'UNIT_PROVENANCE_INCOMPLETE',
    message:
      'A unit must come either from a donation collected here or from a recorded ' +
      'consignment, and cannot come from both.',
    action:
      'For a unit prepared here, select its donation. For a received unit, book ' +
      'the consignment in first and enter the unit against it.',
  },
  unit_receipts_documentation_present: {
    code: 'SUPPLIER_DOCUMENTATION_MISSING',
    message: "The consignment has no reference to the supplier's release documentation.",
    action:
      'Enter the certificate or release-note reference from the paperwork that ' +
      'came with the delivery.',
  },
  unit_receipts_rejection_reasoned: {
    code: 'REASON_REQUIRED',
    message: 'Refusing a consignment on arrival temperature requires a written assessment.',
    action:
      'Record what was measured and observed — the temperature reading, the state ' +
      'of the coolant and the condition of the box.',
  },
  facilities_has_a_source_of_stock: {
    code: 'VALIDATION_FAILED',
    message:
      'A facility must either collect donations or receive units from a supplier; ' +
      'one configured for neither could never hold stock.',
    action: 'Enable collection, external receipt, or both for this facility.',
  },
  external_suppliers_code_format: {
    code: 'VALIDATION_FAILED',
    message:
      'A supplier code must be 2 to 24 characters, upper case, digits, hyphen or underscore.',
    action: 'Shorten the code or remove the unsupported characters.',
  },
  external_suppliers_code_key: {
    code: 'DUPLICATE_IDENTIFIER',
    message: 'A supplier with this code is already registered at this facility.',
    action: 'Use the existing supplier, or choose a different code.',
  },

  // --- Modules M2-M4 (migration 0012 triggers and existing keys) ---------
  // The triggers raise with USING CONSTRAINT so they land here rather than as
  // a generic integrity refusal.
  donations_initial_state: {
    code: 'ILLEGAL_STATE_TRANSITION',
    message: 'A donation must be recorded as in progress or collected when it is created.',
    action: 'Record the donation first; processing and discard are recorded as later steps.',
  },
  donations_donor_not_deferred: {
    code: 'DONOR_DEFERRED',
    message: 'This donor has an active deferral.',
    action:
      'Do not collect. If a clinician has decided collection is safe, record a reasoned override (donor:defer:override).',
  },
  test_results_result_immutable: {
    code: 'ILLEGAL_STATE_TRANSITION',
    message: 'A recorded test result cannot be edited.',
    action:
      'Amend it instead: the original is kept, and the correction supersedes it with a reason.',
  },
  test_results_verification_transition: {
    code: 'ILLEGAL_STATE_TRANSITION',
    message: 'This result has already been verified or rejected.',
    action: 'To correct it, amend the result; the verification already recorded stands.',
  },
  test_results_live_donation_key: {
    code: 'RESULT_ALREADY_RECORDED',
    message: 'A result for this test is already recorded on this donation.',
    action: 'To correct it, amend the existing result rather than recording a second one.',
  },
  blood_units_not_from_reactive_donation: {
    code: 'BLOCKING_TEST_RESULT',
    message: 'Components cannot be prepared from a donation with a reactive mandatory marker.',
    action: 'Discard the donation and follow the reactive-donor procedure.',
  },
  blood_units_not_from_discarded_donation: {
    code: 'ILLEGAL_STATE_TRANSITION',
    message: 'Components cannot be prepared from a discarded donation.',
    action: 'Check the donation identification number on the bag.',
  },
  blood_units_expiry_never_extended: {
    code: 'EXPIRY_EXTENSION_FORBIDDEN',
    message: "Processing can only shorten a unit's shelf life, never extend it.",
    action: 'Check the product and the modification; the original expiry stands.',
  },
  unit_modifications_no_expiry_extension: {
    code: 'EXPIRY_EXTENSION_FORBIDDEN',
    message: "Processing can only shorten a unit's shelf life, never extend it.",
    action: 'Check the product and the modification; the original expiry stands.',
  },
  blood_units_group_fixed_after_release: {
    code: 'ILLEGAL_STATE_TRANSITION',
    message: "A released unit's blood group cannot be changed.",
    action: 'Quarantine the unit and raise a deviation for investigation.',
  },
  blood_units_discard_approved: {
    code: 'ILLEGAL_STATE_TRANSITION',
    message: 'A unit can only be discarded through an approved discard request.',
    action: 'Request the discard; a second person approves it.',
  },
  unit_discards_open_per_unit: {
    code: 'DUPLICATE_IDENTIFIER',
    message: 'A discard request is already open for this unit.',
    action: 'Approve or reject the open request instead of raising another.',
  },
  // --- Stock counts (migration 0016) ---------------------------------------
  stock_counts_one_open_per_facility: {
    code: 'STOCK_COUNT_ALREADY_OPEN',
    message: 'A stock count is already in progress at this facility.',
    action: 'Join the count in progress, or complete or abandon it before starting another.',
  },
  stock_counts_reconciler_independent: {
    code: 'SAME_ACTOR_FORBIDDEN',
    message: 'A stock count must be reconciled by someone who did not count it (SOD-10).',
    action: 'Refer the reconciliation to a quality officer or administrator who did not count.',
  },
  stock_counts_status_transition: {
    code: 'STOCK_COUNT_NOT_OPEN',
    message: 'This stock count has already moved on and cannot go back.',
    action: 'Refresh the count to see where it stands.',
  },
  stock_counts_closed_immutable: {
    code: 'STOCK_COUNT_NOT_OPEN',
    message: 'This stock count is closed. Its record cannot change.',
    action: 'Start a new count if the shelf needs counting again.',
  },
  stock_count_lines_count_open: {
    code: 'STOCK_COUNT_NOT_OPEN',
    message: 'This stock count is no longer taking scans.',
    action: 'Start a new count if the shelf needs counting again.',
  },
  stock_count_lines_append_only: {
    code: 'ILLEGAL_STATE_TRANSITION',
    message: 'A counted line is evidence and cannot be changed or removed.',
    action: 'Record what you found in the reconciliation note instead.',
  },
  stock_count_lines_unit_once: {
    code: 'UNIT_ALREADY_COUNTED',
    message: 'This unit has already been counted in this stock count.',
    action: 'Count the next bag. If it was found in two places, tell the quality officer.',
  },
  stock_count_lines_identifier_once: {
    code: 'UNIT_ALREADY_COUNTED',
    message: 'This label has already been recorded in this stock count.',
    action: 'Count the next bag.',
  },
  stock_count_lines_within_scope: {
    code: 'VALIDATION_FAILED',
    message: 'That location is outside the area this count covers.',
    action: 'Choose a location inside the count’s area.',
  },
  blood_units_not_into_running_excursion: {
    code: 'STORAGE_LOCATION_UNSUITABLE',
    message:
      'That device is out of range: its excursion is still running, so a bag put there now would be exposed.',
    action: 'Choose another store. Use this one only after a reading inside its range.',
  },
  temperature_excursions_units_dispositioned: {
    code: 'EXCURSION_UNITS_PENDING',
    message: 'This excursion still has affected units with no disposition.',
    action: 'Record retained, discarded or quarantined for every affected unit, then close it.',
  },
  unit_temperature_excursion_unresolved: {
    code: 'TEMPERATURE_EXCURSION_UNRESOLVED',
    message: 'This unit was exposed to a temperature excursion that has not been reviewed.',
    action: 'A reviewer must disposition the unit on the excursion before it can be used.',
  },
  donors_national_id_key: {
    code: 'DUPLICATE_IDENTIFIER',
    message: 'A donor with this national identifier is already registered at this facility.',
    action:
      'Search for the existing donor record and use it. Records are never merged automatically.',
  },
  blood_units_number_key: {
    code: 'DUPLICATE_IDENTIFIER',
    message: 'A unit with this number is already in the system.',
    action:
      'Scan the bag again. If the number really is a duplicate, quarantine the bag and raise a deviation.',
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
