/**
 * Canonical permission catalogue.
 *
 * The normative source is `docs/02-roles-and-permissions.md`. This file is the
 * machine-readable form of that document; `permissions.test.ts` asserts the two
 * agree on count and shape, and the API asserts at startup that every route
 * declares a permission drawn from this list.
 *
 * Flags carry real enforcement weight:
 *   clinical     -> may never be held by a service principal, and may never be
 *                   granted by break-glass elevation. Enforced by database
 *                   trigger (migration 0010), not only here.
 *   reason       -> the API rejects the request without a substantive reason,
 *                   and the audit entry is required to carry it.
 *   secondActor  -> a different-actor rule applies on the record. See
 *                   SEPARATION_OF_DUTIES below.
 */

export interface PermissionDefinition {
  readonly key: string;
  readonly resource: string;
  readonly action: string;
  readonly qualifier?: string;
  readonly description: string;
  /** Authorises a clinical act. Humans only; never elevatable. */
  readonly clinical?: true;
  /** Requires a recorded reason. */
  readonly reason?: true;
  /** Subject to a different-actor rule on the same record. */
  readonly secondActor?: true;
}

function define(
  key: string,
  description: string,
  flags: Pick<PermissionDefinition, 'clinical' | 'reason' | 'secondActor'> = {},
): PermissionDefinition {
  const parts = key.split(':');
  const resource = parts[0];
  const action = parts[1];
  if (resource === undefined || action === undefined) {
    throw new Error(`permission key must be at least "resource:action": ${key}`);
  }
  const qualifier = parts.length > 2 ? parts.slice(2).join(':') : undefined;
  return {
    key,
    resource,
    action,
    ...(qualifier !== undefined ? { qualifier } : {}),
    description,
    ...flags,
  };
}

// ---------------------------------------------------------------------------
// System and platform
// ---------------------------------------------------------------------------
const SYSTEM = [
  define('system:config:read', 'View system-wide configuration'),
  define('system:config:update', 'Change system-wide configuration'),
  define('system:facility:create', 'Create a facility'),
  define('system:facility:update', 'Update facility details'),
  define('system:facility:read', 'List and view facilities'),
  define('system:integration:manage', 'Configure outbound integrations'),
  define('system:job:read', 'View background job and queue state'),
  define('system:job:manage', 'Retry, cancel or requeue background jobs'),
  define('system:health:read', 'View detailed health and diagnostics'),
] as const;

// ---------------------------------------------------------------------------
// Users, roles and access
// ---------------------------------------------------------------------------
const ACCESS = [
  define('user:read', 'List and view staff users within scope'),
  define('user:create', 'Create a staff user'),
  define('user:update', "Update a staff user's profile"),
  define('user:deactivate', 'Deactivate a staff user and revoke sessions', { reason: true }),
  define('user:role:assign', 'Assign or revoke a role for a user'),
  define('user:mfa:reset', "Reset a user's second factor", { reason: true }),
  define('user:password:reset', 'Trigger a password reset for a user'),
  define('user:session:revoke', "Terminate another user's active sessions", { reason: true }),
  define('role:read', 'View roles and their permission sets'),
  define('role:manage', 'Create or modify custom roles'),
] as const;

// ---------------------------------------------------------------------------
// Facility configuration
// ---------------------------------------------------------------------------
const FACILITY = [
  define('facility:read', "View own facility's configuration"),
  define('facility:update', "Update own facility's operational configuration"),
  define('facility:location:manage', 'Manage storage locations and devices'),
  define('facility:product:manage', 'Manage the component catalogue and shelf lives'),
  define('facility:testpanel:manage', 'Define the mandatory test panel and assays'),
  define('facility:threshold:manage', 'Set stock thresholds and reservation windows'),
] as const;

// ---------------------------------------------------------------------------
// Hospitals
// ---------------------------------------------------------------------------
const HOSPITAL = [
  define('hospital:read', 'View registered hospitals'),
  define('hospital:create', 'Register a hospital'),
  define('hospital:update', 'Update hospital details'),
  define('hospital:approve', 'Approve a pending hospital registration'),
  define('hospital:suspend', 'Suspend or reinstate a hospital', { reason: true }),
  define('hospital:user:read:own', "View users of one's own hospital"),
  define('hospital:user:manage:own', "Manage users of one's own hospital"),
  define('hospital:user:manage', "Manage any hospital's users"),
] as const;

// ---------------------------------------------------------------------------
// Donors
// ---------------------------------------------------------------------------
const DONOR = [
  define('donor:read', 'View donor operational records'),
  define('donor:read:identity', 'View donor name, contact and national identifier'),
  define('donor:create', 'Register a donor'),
  define('donor:update', 'Update donor details'),
  define('donor:screen', 'Record pre-donation screening and vitals'),
  define('donor:defer', 'Apply a deferral', { reason: true }),
  define('donor:defer:override', 'Proceed despite an active deferral', {
    reason: true,
    clinical: true,
  }),
  define('donor:merge', 'Merge duplicate donor records', { reason: true, secondActor: true }),
  define('donor:export', 'Export donor data', { reason: true }),
] as const;

// ---------------------------------------------------------------------------
// Donations
// ---------------------------------------------------------------------------
const DONATION = [
  define('donation:read', 'View donation records'),
  define('donation:create', 'Create a donation and assign a DIN'),
  define('donation:update', 'Correct donation details before release', { reason: true }),
  define('donation:discard', 'Record a donation as discarded at collection', { reason: true }),
  define('donation:session:manage', 'Manage collection and drive sessions'),
] as const;

// ---------------------------------------------------------------------------
// Testing
// ---------------------------------------------------------------------------
const TESTING = [
  define('test:read', 'View test results'),
  define('test:record', 'Record a test result', { clinical: true }),
  define('test:verify', "Verify another user's recorded result", {
    clinical: true,
    secondActor: true,
  }),
  define('test:amend', 'Amend a verified result', { clinical: true, reason: true }),
  define('test:panel:read', 'View the mandatory panel definition'),
] as const;

// ---------------------------------------------------------------------------
// Components and units
// ---------------------------------------------------------------------------
const UNIT = [
  define('unit:read', 'View blood units and their status'),
  define('unit:create', 'Create units from a donation'),
  define('unit:update', 'Update unit attributes'),
  define('unit:label:print', 'Print or reprint a unit label'),
  define('unit:modify', 'Record irradiation, leucodepletion, washing, volume reduction'),
  define('unit:split', 'Split a unit into aliquots'),
  define('unit:pool', 'Pool units'),
  define('unit:release', 'Release a unit to available stock', {
    clinical: true,
    secondActor: true,
  }),
  define('unit:quarantine', 'Place a unit in quarantine', { reason: true }),
  define('unit:unquarantine', 'Release a unit from quarantine', {
    clinical: true,
    reason: true,
  }),
  define('unit:discard:request', 'Request discard of a unit', { reason: true }),
  define('unit:discard:approve', 'Approve a discard', { reason: true, secondActor: true }),
  define('unit:recall', 'Raise a recall or look-back block', { reason: true }),
  // Booking in a consignment is a custody act, not a clinical one: it records
  // what physically arrived and in what condition. The decision to trust it
  // and pass the units into stock remains `unit:release`, which is clinical
  // and held by two roles only. SOD-3 forbids one person doing both
  // (migration 0011).
  define('unit:receive:external', 'Enter units received from an external supplier'),
] as const;

// ---------------------------------------------------------------------------
// External suppliers
//
// Only meaningful at a facility with receives_external_units set — a hospital
// transfusion laboratory, or a collecting bank that also imports stock.
// ---------------------------------------------------------------------------
const SUPPLIER = [
  define('supplier:read', 'View registered external blood suppliers'),
  define('supplier:manage', 'Register, amend or suspend an external supplier'),
] as const;

// ---------------------------------------------------------------------------
// Inventory and cold chain
// ---------------------------------------------------------------------------
const INVENTORY = [
  define('inventory:read', 'View stock positions and movement history'),
  define('inventory:move', 'Record a physical movement between locations'),
  define('inventory:count', 'Perform a stock count'),
  define('inventory:count:reconcile', 'Approve a stock count variance', { reason: true }),
  define('inventory:transfer:create', 'Despatch a transfer to another facility'),
  define('inventory:transfer:receive', 'Receive an inbound transfer'),
  define('temperature:read', 'View temperature records'),
  define('temperature:record', 'Record a temperature reading'),
  define('temperature:excursion:review', 'Review and disposition a temperature excursion', {
    clinical: true,
  }),
] as const;

// ---------------------------------------------------------------------------
// Patients
// ---------------------------------------------------------------------------
const PATIENT = [
  define('patient:read', 'View patient operational records'),
  define('patient:read:identity', 'View patient name and identifiers'),
  define('patient:create', 'Create a transfusion-scoped patient record'),
  define('patient:update', 'Update patient details'),
  define('patient:history:read', "View a patient's transfusion history"),
] as const;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
const REQUEST = [
  define('request:read', 'View all requests within facility scope'),
  define('request:read:own', "View only one's own hospital's requests"),
  define('request:create', 'Create a request on behalf of a hospital'),
  define('request:create:own', "Create a request for one's own hospital"),
  define('request:update', 'Update a request'),
  define('request:update:own', "Update one's own hospital's request before acceptance"),
  define('request:accept', 'Accept a submitted request into the workflow'),
  define('request:reject', 'Reject a request', { reason: true }),
  define('request:cancel', 'Cancel a request', { reason: true }),
  define('request:cancel:own', "Cancel one's own hospital's pre-issue request", { reason: true }),
  define('request:prioritise', 'Change the urgency of a request', { reason: true }),
  define('request:sample:receive', 'Record receipt and acceptance of a patient sample'),
] as const;

// ---------------------------------------------------------------------------
// Compatibility and reservation
// ---------------------------------------------------------------------------
const COMPATIBILITY = [
  define('compatibility:read', 'View compatibility test records'),
  define('compatibility:perform', 'Perform and record a crossmatch', { clinical: true }),
  define('compatibility:verify', 'Verify a crossmatch result', {
    clinical: true,
    secondActor: true,
  }),
  define('reservation:read', 'View reservations'),
  define('reservation:create', 'Reserve a unit against a request', { clinical: true }),
  define('reservation:extend', "Extend a reservation's expiry", { reason: true }),
  define('reservation:cancel', 'Release a reservation early'),
] as const;

// ---------------------------------------------------------------------------
// Issue and outcome
// ---------------------------------------------------------------------------
const ISSUANCE = [
  define('issuance:read', 'View issue records'),
  define('issuance:read:own', "View issues to one's own hospital"),
  define('issuance:authorise', 'Authorise that a request may be issued', { clinical: true }),
  define('issuance:issue', 'Perform the physical issue', {
    clinical: true,
    secondActor: true,
  }),
  define('issuance:check', 'Act as the independent second checker', {
    clinical: true,
    secondActor: true,
  }),
  define('issuance:emergency', 'Authorise emergency uncrossmatched issue', {
    clinical: true,
    reason: true,
  }),
  define('issuance:receipt:confirm:own', "Confirm receipt of units at one's own hospital"),
  define('issuance:return:receive', 'Receive a returned unit and assess it'),
  define('issuance:return:disposition', 'Decide back-to-stock or discard for a returned unit', {
    clinical: true,
    reason: true,
  }),
  define('transfusion:outcome:record', 'Record a transfusion outcome'),
  define('transfusion:outcome:record:own', "Record a transfusion outcome for one's own hospital"),
  define('transfusion:reaction:report', 'Report a suspected transfusion reaction'),
  define('transfusion:reaction:investigate', 'Investigate and close a reported reaction'),
] as const;

// ---------------------------------------------------------------------------
// Quality
// ---------------------------------------------------------------------------
const QUALITY = [
  define('quality:deviation:read', 'View deviations and non-conformances'),
  define('quality:deviation:create', 'Raise a deviation'),
  define('quality:deviation:close', 'Close a deviation with root cause'),
  define('quality:review:read', 'View the retrospective review queue'),
  define('quality:review:close', 'Close a retrospective review item', { secondActor: true }),
  define('quality:document:manage', 'Manage SOP and quality documents'),
] as const;

// ---------------------------------------------------------------------------
// Availability — the privacy boundary of the hospital portal
// ---------------------------------------------------------------------------
const AVAILABILITY = [
  define(
    'availability:read:aggregate',
    'Read counts only by component and group; no unit identifiers and no personal data',
  ),
  define('availability:read:detail', 'Read unit-level availability including identifiers'),
] as const;

// ---------------------------------------------------------------------------
// Audit, reporting, notifications
// ---------------------------------------------------------------------------
const AUDIT = [
  define('audit:read', 'Read the audit log within facility scope'),
  define('audit:read:all', 'Read the audit log across all facilities'),
  define('audit:export', 'Export a tamper-evident audit package', { reason: true }),
  define('audit:verify', 'Run the audit hash-chain integrity check'),
  define('trace:read', 'Run forward and reverse traceability queries'),
  define('report:read', 'Run standard operational reports'),
  define('report:export', 'Export report output'),
  define('report:export:identified', 'Export reports containing patient or donor identity', {
    reason: true,
  }),
  define('notification:read:own', "Read one's own notifications"),
  define('notification:template:manage', 'Manage notification templates'),
  define('notification:broadcast', 'Send a broadcast notification'),
] as const;

export const PERMISSIONS: readonly PermissionDefinition[] = [
  ...SYSTEM,
  ...ACCESS,
  ...FACILITY,
  ...HOSPITAL,
  ...DONOR,
  ...DONATION,
  ...TESTING,
  ...UNIT,
  ...SUPPLIER,
  ...INVENTORY,
  ...PATIENT,
  ...REQUEST,
  ...COMPATIBILITY,
  ...ISSUANCE,
  ...QUALITY,
  ...AVAILABILITY,
  ...AUDIT,
];

export const PERMISSION_KEYS: readonly string[] = PERMISSIONS.map((p) => p.key);

export const PERMISSION_BY_KEY: ReadonlyMap<string, PermissionDefinition> = new Map(
  PERMISSIONS.map((p) => [p.key, p]),
);

/** Permissions that authorise a clinical act. Humans only; never elevatable. */
export const CLINICAL_PERMISSIONS: readonly string[] = PERMISSIONS.filter((p) => p.clinical).map(
  (p) => p.key,
);

/** Permissions whose use requires a recorded reason. */
export const REASON_REQUIRED_PERMISSIONS: readonly string[] = PERMISSIONS.filter(
  (p) => p.reason,
).map((p) => p.key);

export function isPermissionKey(value: string): boolean {
  return PERMISSION_BY_KEY.has(value);
}

export function assertPermissionKey(value: string): string {
  if (!isPermissionKey(value)) {
    throw new Error(
      `unknown permission "${value}". Add it to packages/contracts/src/permissions.ts and to docs/02-roles-and-permissions.md.`,
    );
  }
  return value;
}

/**
 * Separation-of-duties rules (RBAC §6). Role grants cannot express "not the
 * same person", so these are checked against the record. Each has a matching
 * database constraint or trigger named in `enforcedBy`.
 */
export interface SeparationRule {
  readonly id: string;
  readonly description: string;
  readonly table: string;
  readonly actorColumn: string;
  readonly counterpartColumn: string;
  readonly enforcedBy: string;
}

export const SEPARATION_OF_DUTIES: readonly SeparationRule[] = [
  {
    id: 'SOD-1',
    description: 'A test result is verified by someone other than the person who recorded it',
    table: 'test_results',
    actorColumn: 'verified_by',
    counterpartColumn: 'recorded_by',
    enforcedBy: 'CHECK test_results_distinct_verifier',
  },
  {
    id: 'SOD-2',
    description: 'A crossmatch is verified by someone other than the person who performed it',
    table: 'compatibility_tests',
    actorColumn: 'verified_by',
    counterpartColumn: 'performed_by',
    enforcedBy: 'CHECK compatibility_distinct_verifier',
  },
  {
    id: 'SOD-3',
    description: 'A unit is not released by anyone who recorded a gating test result for it',
    table: 'unit_releases',
    actorColumn: 'released_by',
    counterpartColumn: 'test_results.recorded_by',
    enforcedBy: 'TRIGGER unit_releases_enforce_separation',
  },
  {
    id: 'SOD-4',
    description: 'The independent checker at issue differs from the issuing officer',
    table: 'issuances',
    actorColumn: 'checked_by',
    counterpartColumn: 'issued_by',
    enforcedBy: 'CHECK issuances_distinct_checker',
  },
  {
    id: 'SOD-5',
    description: 'Where facility policy requires it, the authoriser differs from the issuer',
    table: 'issuances',
    actorColumn: 'authorised_by',
    counterpartColumn: 'issued_by',
    enforcedBy: 'domain guard (facility setting require_authoriser_distinct_from_issuer)',
  },
  {
    id: 'SOD-6',
    description: 'A discard is approved by someone other than the requester',
    table: 'unit_discards',
    actorColumn: 'approved_by',
    counterpartColumn: 'requested_by',
    enforcedBy: 'CHECK unit_discards_distinct_approver',
  },
  {
    id: 'SOD-7',
    description: 'A donor record merge requires two distinct approvers',
    table: 'donor_merges',
    actorColumn: 'approved_by',
    counterpartColumn: 'requested_by',
    enforcedBy: 'domain guard (table added in Section 2, M2)',
  },
  {
    id: 'SOD-8',
    description: 'A user cannot assign themselves a role they do not already hold',
    table: 'user_role_assignments',
    actorColumn: 'granted_by',
    counterpartColumn: 'user_id',
    enforcedBy: 'domain guard in the role assignment service',
  },
  {
    id: 'SOD-9',
    description: 'A quality review is not closed by the person whose action triggered it',
    table: 'quality_reviews',
    actorColumn: 'reviewed_by',
    counterpartColumn: 'triggered_by',
    enforcedBy: 'CHECK quality_reviews_distinct_reviewer',
  },
  {
    id: 'SOD-10',
    description: 'A stock count is reconciled by someone who did not start, scan or complete it',
    table: 'stock_counts',
    actorColumn: 'reconciled_by',
    counterpartColumn: 'started_by, completed_by, stock_count_lines.counted_by',
    enforcedBy: 'TRIGGER stock_counts_enforce_transition (stock_counts_reconciler_independent)',
  },
] as const;
