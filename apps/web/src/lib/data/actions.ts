'use server';

/**
 * Every write the web app can make. Each is a server action that calls the
 * API — the only writer to the database — as the current user.
 *
 * Nothing here decides anything. The API checks the permission, re-evaluates
 * every gate inside its transaction, and the database checks again. A refusal
 * comes back as the API worded it — what is wrong and what to do — and is
 * shown as given.
 *
 * Every form carries an idempotency key (`_key`), minted when the form is
 * drawn. A double-click, or a retry after a dropped connection, replays the
 * first answer instead of acting twice.
 */

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { ApiError, ApiUnavailable, DEV_ROLE_COOKIE, apiPost } from './api';

export type ActionState =
  | { readonly status: 'idle' }
  | { readonly status: 'ok'; readonly message: string; readonly data?: unknown }
  | {
      readonly status: 'error';
      readonly code: string;
      readonly message: string;
      readonly requiredAction: string | null;
      readonly blockingReasons: readonly string[];
      readonly findings: ReadonlyArray<{ code: string; reason: string; requiredAction: string }>;
      readonly fieldErrors: Readonly<Record<string, readonly string[]>>;
      /** Records the refusal points at, e.g. the possible duplicates to check. */
      readonly records: ReadonlyArray<{ readonly label: string; readonly href: string }>;
    };

// ---------------------------------------------------------------------------
// Plumbing
// ---------------------------------------------------------------------------

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function required(form: FormData, name: string): string {
  return text(form, name) ?? '';
}

function int(form: FormData, name: string): number | undefined {
  const value = text(form, name);
  if (value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : undefined;
}

function instant(form: FormData, name: string): string | undefined {
  // <input type="datetime-local"> has no zone; the browser sends local time.
  const value = text(form, name);
  return value === undefined ? undefined : new Date(value).toISOString();
}

/**
 * A refusal that asks the person to check other records must show them, or
 * "check each record" names nothing to check. Possible duplicate donors are
 * the one case today; each becomes a link the person can open.
 */
function recordsIn(
  details: Readonly<Record<string, unknown>>,
): Array<{ label: string; href: string }> {
  const duplicates = details['possibleDuplicates'];
  if (!Array.isArray(duplicates)) return [];
  return duplicates.flatMap((d: unknown) => {
    if (typeof d !== 'object' || d === null) return [];
    const r = d as {
      donorNumber?: unknown;
      givenName?: unknown;
      familyName?: unknown;
      dateOfBirth?: unknown;
    };
    if (typeof r.donorNumber !== 'string') return [];
    const name =
      typeof r.givenName === 'string' && typeof r.familyName === 'string'
        ? `${r.givenName} ${r.familyName}, `
        : '';
    const born = typeof r.dateOfBirth === 'string' ? `born ${r.dateOfBirth}` : '';
    return [{ label: `${r.donorNumber} — ${name}${born}`, href: `/donors/${r.donorNumber}` }];
  });
}

function errorState(error: unknown): ActionState {
  if (error instanceof ApiError) {
    const blockers = error.details['blockers'];
    const findings = error.details['findings'];
    const list = Array.isArray(blockers) ? blockers : Array.isArray(findings) ? findings : [];
    return {
      status: 'error',
      code: error.code,
      message: error.message,
      requiredAction: error.requiredAction,
      blockingReasons: error.blockingReasons,
      findings: list as Array<{ code: string; reason: string; requiredAction: string }>,
      fieldErrors: error.fieldErrors,
      records: recordsIn(error.details),
    };
  }
  if (error instanceof ApiUnavailable) {
    return {
      status: 'error',
      code: 'API_UNAVAILABLE',
      message: error.message,
      requiredAction: 'Start the API, then try again. Nothing was recorded.',
      blockingReasons: [],
      findings: [],
      fieldErrors: {},
      records: [],
    };
  }
  throw error;
}

async function post(
  form: FormData,
  path: string,
  body: unknown,
  success: string,
  options: { readonly reason?: string | undefined } = {},
): Promise<ActionState & { readonly result?: unknown }> {
  try {
    const key = text(form, '_key');
    const result = await apiPost<unknown>(path, body, {
      ...(key !== undefined ? { idempotencyKey: key } : {}),
      ...(options.reason !== undefined ? { reason: options.reason } : {}),
    });
    revalidatePath('/', 'layout');
    return { status: 'ok', message: success, data: result, result };
  } catch (error) {
    return errorState(error);
  }
}

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

const DEV_ROLES = new Set([
  'bb_admin',
  'quality_officer',
  'lab_scientist',
  'bb_officer',
  'inventory_officer',
  'issuing_officer',
  'auditor',
  'system_admin',
]);

/** Switch the development identity. Not a login: the API decides what it may do. */
export async function setDevRole(form: FormData): Promise<void> {
  if (process.env.NODE_ENV !== 'development' || process.env['VERCEL']) return;
  const role = text(form, 'role');
  if (role === undefined || !DEV_ROLES.has(role)) return;
  const store = await cookies();
  store.set(DEV_ROLE_COOKIE, role, {
    path: '/',
    sameSite: 'lax',
    httpOnly: true,
    maxAge: 60 * 60 * 24 * 30,
  });
  revalidatePath('/', 'layout');
}

// ---------------------------------------------------------------------------
// Donors (M2)
// ---------------------------------------------------------------------------

export async function registerDonor(_prev: ActionState, form: FormData): Promise<ActionState> {
  const outcome = await post(
    form,
    '/donors',
    {
      givenName: required(form, 'givenName'),
      familyName: required(form, 'familyName'),
      dateOfBirth: required(form, 'dateOfBirth'),
      sexAtBirth: required(form, 'sexAtBirth'),
      kind: text(form, 'kind') ?? 'voluntary',
      nationalId: text(form, 'nationalId'),
      phone: text(form, 'phone'),
      email: text(form, 'email'),
      occupation: text(form, 'occupation'),
      consentVersion: text(form, 'consentVersion'),
      confirmNotDuplicate: text(form, 'confirmNotDuplicate') === 'on',
    },
    'Donor registered.',
  );
  if (outcome.status !== 'ok') return outcome;
  const donorNumber = (outcome.result as { donor?: { donorNumber?: string } }).donor?.donorNumber;
  redirect(donorNumber === undefined ? '/donors' : `/donors/${donorNumber}`);
}

export async function recordConsent(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/donors/${required(form, 'donorId')}/consent`,
    { version: required(form, 'version') },
    'Consent recorded.',
  );
}

/**
 * Withdraw consent to donate. Takes effect for the next attendance: a donation
 * cannot be recorded without current consent. Donations already collected are
 * unchanged — what happens to them is a separate, recorded decision.
 */
export async function withdrawConsent(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/donors/${required(form, 'donorId')}/consent/withdraw`,
    { reason: required(form, 'reason') },
    'Consent withdrawn. No donation can be recorded until new consent is taken.',
  );
}

export async function deferDonor(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/donors/${required(form, 'donorId')}/deferrals`,
    {
      reasonCode: required(form, 'reasonCode'),
      detail: text(form, 'detail'),
      endsOn: text(form, 'endsOn'),
    },
    'Deferral recorded.',
    { reason: required(form, 'reason') },
  );
}

export async function liftDeferral(_prev: ActionState, form: FormData): Promise<ActionState> {
  const reason = required(form, 'reason');
  return post(
    form,
    `/donors/${required(form, 'donorId')}/deferrals/${required(form, 'deferralId')}/lift`,
    { reason },
    'Deferral lifted.',
    { reason },
  );
}

export async function recordScreening(_prev: ActionState, form: FormData): Promise<ActionState> {
  const passed = required(form, 'passed') === 'yes';
  return post(
    form,
    `/donors/${required(form, 'donorId')}/screenings`,
    {
      questionnaireVersion: text(form, 'questionnaireVersion') ?? 'Q-2026-1',
      answers: {},
      vitals: {
        haemoglobinGdl: text(form, 'haemoglobinGdl') ?? null,
        weightKg: text(form, 'weightKg') ?? null,
        temperatureC: text(form, 'temperatureC') ?? null,
        pulseBpm: int(form, 'pulseBpm') ?? null,
        systolicMmHg: int(form, 'systolicMmHg') ?? null,
        diastolicMmHg: int(form, 'diastolicMmHg') ?? null,
      },
      passed,
      ...(passed ? {} : { failureReasonCode: text(form, 'failureReasonCode') }),
      notes: text(form, 'notes'),
    },
    passed ? 'Screening recorded: passed.' : 'Screening recorded: did not pass.',
  );
}

// ---------------------------------------------------------------------------
// Donations (M2)
// ---------------------------------------------------------------------------

export async function recordDonation(_prev: ActionState, form: FormData): Promise<ActionState> {
  const overrideReason = text(form, 'overrideReason');
  const outcome = await post(
    form,
    '/donations',
    {
      donorId: required(form, 'donorId'),
      screeningId: required(form, 'screeningId'),
      kind: text(form, 'kind') ?? 'whole_blood',
      bagLotNumber: text(form, 'bagLotNumber'),
      anticoagulant: text(form, 'anticoagulant'),
      venepunctureSite: text(form, 'venepunctureSite'),
      ...(overrideReason !== undefined ? { override: { reason: overrideReason } } : {}),
    },
    'Donation recorded.',
  );
  if (outcome.status !== 'ok') return outcome;
  const din = (outcome.result as { din?: string }).din;
  redirect(din === undefined ? '/donations' : `/donations/${din}`);
}

export async function completeDonation(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/donations/${required(form, 'donationId')}/complete`,
    { volumeMl: int(form, 'volumeMl') ?? 0 },
    'Collection completed.',
  );
}

export async function discardDonation(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/donations/${required(form, 'donationId')}/discard`,
    { reasonCode: required(form, 'reasonCode'), detail: text(form, 'detail') },
    'Donation discarded.',
    { reason: required(form, 'reason') },
  );
}

/** A donor complication: recorded against the donation, whatever became of the bag. */
export async function recordAdverseReaction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  return post(
    form,
    `/donations/${required(form, 'donationId')}/adverse-reactions`,
    {
      reactionType: required(form, 'reactionType'),
      severity: required(form, 'severity'),
      onsetAt: instant(form, 'onsetAt'),
      description: required(form, 'description'),
      management: text(form, 'management'),
      outcome: text(form, 'outcome'),
    },
    'Donor reaction recorded.',
  );
}

export async function printDonationLabel(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/donations/${required(form, 'donationId')}/label`,
    {},
    'Label ready to print.',
  );
}

// ---------------------------------------------------------------------------
// Testing (M3)
// ---------------------------------------------------------------------------

function resultBody(form: FormData): Record<string, unknown> {
  const forward = text(form, 'forwardAbo');
  if (forward !== undefined || text(form, 'rhD') !== undefined) {
    return {
      grouping: {
        forwardAbo: forward ?? null,
        reverseAbo: text(form, 'reverseAbo') ?? null,
        rhD: text(form, 'rhD') ?? null,
      },
      assayLot: text(form, 'assayLot'),
    };
  }
  return { outcome: text(form, 'outcome'), assayLot: text(form, 'assayLot') };
}

export async function recordResult(_prev: ActionState, form: FormData): Promise<ActionState> {
  const donationId = text(form, 'donationId');
  const unitId = text(form, 'unitId');
  return post(
    form,
    '/test-results',
    {
      ...(donationId !== undefined ? { donationId } : {}),
      ...(unitId !== undefined ? { unitId } : {}),
      testCode: required(form, 'testCode'),
      ...resultBody(form),
    },
    'Result recorded. A second person verifies it.',
  );
}

export async function verifyResult(_prev: ActionState, form: FormData): Promise<ActionState> {
  const decision = required(form, 'decision');
  return post(
    form,
    `/test-results/${required(form, 'resultId')}/verify`,
    { decision, note: text(form, 'note') },
    decision === 'verify' ? 'Result verified.' : 'Result rejected.',
  );
}

export async function amendResult(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/test-results/${required(form, 'resultId')}/amend`,
    resultBody(form),
    'Result amended. The original is kept; the correction needs verifying.',
    { reason: required(form, 'reason') },
  );
}

export async function resolveDiscrepancy(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/donations/${required(form, 'donationId')}/group-discrepancy/resolve`,
    {},
    'Discrepancy resolved: the donor’s recorded group was corrected.',
    { reason: required(form, 'reason') },
  );
}

// ---------------------------------------------------------------------------
// Components and release (M3)
// ---------------------------------------------------------------------------

export async function prepareComponents(_prev: ActionState, form: FormData): Promise<ActionState> {
  const codes = form.getAll('productCode').map(String);
  const locations = form.getAll('locationId').map(String);
  const components = codes
    .map((productCode, i) => ({ productCode, locationId: locations[i] ?? '' }))
    .filter((c) => c.productCode !== '' && c.locationId !== '');
  return post(
    form,
    `/donations/${required(form, 'donationId')}/components`,
    { components },
    'Components prepared into quarantine.',
  );
}

export async function printUnitLabel(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/units/${required(form, 'unitId')}/label`,
    {},
    'Label ready to print. Fix it to the bag, then scan it.',
  );
}

export async function verifyUnitLabel(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/units/${required(form, 'unitId')}/label/verify`,
    { scanned: required(form, 'scanned') },
    'Label verified against the record.',
  );
}

export async function modifyUnit(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/units/${required(form, 'unitId')}/modifications`,
    { kind: required(form, 'kind') },
    'Processing recorded.',
  );
}

export async function releaseUnit(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/units/${required(form, 'unitId')}/release`,
    { locationId: required(form, 'locationId') },
    'Released into stock.',
  );
}

// ---------------------------------------------------------------------------
// Inventory (M4)
// ---------------------------------------------------------------------------

export async function relocateUnit(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/units/${required(form, 'unitId')}/relocate`,
    { locationId: required(form, 'locationId') },
    'Unit moved.',
  );
}

export async function quarantineUnit(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/units/${required(form, 'unitId')}/quarantine`,
    { locationId: required(form, 'locationId') },
    'Unit quarantined.',
    { reason: required(form, 'reason') },
  );
}

export async function recallUnit(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(form, `/units/${required(form, 'unitId')}/recall`, {}, 'Unit recalled.', {
    reason: required(form, 'reason'),
  });
}

export async function requestDiscard(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/units/${required(form, 'unitId')}/discard-requests`,
    { reasonCode: required(form, 'reasonCode'), detail: text(form, 'detail') },
    'Discard requested. A second person approves it.',
    { reason: required(form, 'reason') },
  );
}

export async function approveDiscard(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/discard-requests/${required(form, 'discardId')}/approve`,
    {},
    'Discard approved.',
    {
      reason: required(form, 'reason'),
    },
  );
}

export async function rejectDiscard(_prev: ActionState, form: FormData): Promise<ActionState> {
  const reason = required(form, 'reason');
  return post(
    form,
    `/discard-requests/${required(form, 'discardId')}/reject`,
    { reason },
    'Discard request rejected.',
    { reason },
  );
}

// ---------------------------------------------------------------------------
// Stock counts (FR-INV-08)
// ---------------------------------------------------------------------------

export async function startStockCount(_prev: ActionState, form: FormData): Promise<ActionState> {
  const scope = text(form, 'scopeLocationId');
  const outcome = await post(
    form,
    '/stock-counts',
    scope === undefined || scope === 'all' ? {} : { scopeLocationId: scope },
    'Count started.',
  );
  if (outcome.status !== 'ok') return outcome;
  const reference = (outcome.result as { reference?: string }).reference;
  redirect(reference === undefined ? '/inventory/counts' : `/inventory/counts/${reference}`);
}

/**
 * One scanned bag. The success message is the API's finding, and the data
 * carries what to do with the bag — the screen shows both, because a
 * recorded variance still leaves a bag in someone's hand.
 */
export async function scanIntoCount(_prev: ActionState, form: FormData): Promise<ActionState> {
  const outcome = await post(
    form,
    `/stock-counts/${required(form, 'countId')}/lines`,
    {
      scanned: required(form, 'scanned'),
      locationId: required(form, 'locationId'),
      note: text(form, 'note'),
    },
    'Recorded.',
  );
  if (outcome.status !== 'ok') return outcome;
  const result = outcome.result as {
    outcome: string;
    finding: string;
    requiredAction: string | null;
  };
  return { status: 'ok', message: result.finding, data: result };
}

export async function completeStockCount(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/stock-counts/${required(form, 'countId')}/complete`,
    { missingNote: text(form, 'missingNote') },
    'Count completed. It now waits for reconciliation by someone who did not count.',
  );
}

export async function reconcileStockCount(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  return post(
    form,
    `/stock-counts/${required(form, 'countId')}/reconcile`,
    {},
    'Count reconciled.',
    { reason: required(form, 'reason') },
  );
}

export async function abandonStockCount(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/stock-counts/${required(form, 'countId')}/abandon`,
    { reason: required(form, 'reason') },
    'Count abandoned. Every line it recorded is kept; no unit was changed.',
  );
}

// ---------------------------------------------------------------------------
// Cold chain (M4)
// ---------------------------------------------------------------------------

export async function recordReading(_prev: ActionState, form: FormData): Promise<ActionState> {
  const outcome = await post(
    form,
    `/locations/${required(form, 'locationId')}/temperature-readings`,
    { temperatureC: required(form, 'temperatureC'), recordedAt: instant(form, 'recordedAt') },
    'Reading recorded.',
  );
  if (outcome.status !== 'ok') return outcome;
  const { excursion, reading } = outcome.result as {
    excursion?: { reference: string; opened: boolean; unitsHeld: number } | null;
    reading?: { outOfRange: boolean };
  };
  if (excursion == null) return outcome;
  if (excursion.opened) {
    return {
      status: 'ok',
      message: `Out of range: excursion ${excursion.reference} opened, ${String(excursion.unitsHeld)} unit(s) held until reviewed.`,
    };
  }
  // The API returns the running excursion on the reading that ends it, too.
  if (reading?.outOfRange === true) {
    return {
      status: 'ok',
      message: `Still out of range: excursion ${excursion.reference} continues, ${String(excursion.unitsHeld)} unit(s) held until reviewed.`,
    };
  }
  return {
    status: 'ok',
    message: `Back in range. Excursion ${excursion.reference} has ended; its units stay held until each has a disposition.`,
  };
}

export async function dispositionUnit(_prev: ActionState, form: FormData): Promise<ActionState> {
  const disposition = required(form, 'disposition');
  return post(
    form,
    `/excursions/${required(form, 'excursionId')}/units/${required(form, 'unitId')}/disposition`,
    {
      disposition,
      reason: required(form, 'reason'),
      quarantineLocationId: text(form, 'quarantineLocationId'),
    },
    'Disposition recorded.',
  );
}

export async function closeExcursion(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/excursions/${required(form, 'excursionId')}/close`,
    {
      rootCause: required(form, 'rootCause'),
      correctiveAction: required(form, 'correctiveAction'),
    },
    'Excursion closed.',
  );
}

// ---------------------------------------------------------------------------
// External receipt (M4, FR-RCV)
// ---------------------------------------------------------------------------

export async function registerSupplier(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    '/suppliers',
    {
      code: required(form, 'code'),
      name: required(form, 'name'),
      isbt128FacilityCode: text(form, 'isbt128FacilityCode'),
      licenceNumber: text(form, 'licenceNumber'),
    },
    'Supplier registered.',
  );
}

/**
 * Suspend or reinstate a supplier. While suspended, none of its units can be
 * released: the database's release gate names SUPPLIER_NOT_ACTIVE for each.
 */
export async function setSupplierStatus(_prev: ActionState, form: FormData): Promise<ActionState> {
  const status = required(form, 'status');
  return post(
    form,
    `/suppliers/${required(form, 'supplierId')}/status`,
    { status, reason: required(form, 'reason') },
    status === 'suspended'
      ? 'Supplier suspended. None of its units can be released until it is reinstated.'
      : 'Supplier reinstated.',
  );
}

export async function bookConsignment(_prev: ActionState, form: FormData): Promise<ActionState> {
  const acceptable = required(form, 'coldChainAcceptable') === 'yes';
  const outcome = await post(
    form,
    '/consignments',
    {
      supplierId: required(form, 'supplierId'),
      supplierReference: required(form, 'supplierReference'),
      documentationReference: required(form, 'documentationReference'),
      declaredUnitCount: int(form, 'declaredUnitCount'),
      transportTemperatureC: text(form, 'transportTemperatureC'),
      coldChainAcceptable: acceptable,
      coldChainAssessment: text(form, 'coldChainAssessment'),
    },
    'Consignment booked in.',
  );
  if (outcome.status !== 'ok') return outcome;
  const id = (outcome.result as { id?: string }).id;
  redirect(id === undefined ? '/inventory/receive' : `/inventory/receive/${id}`);
}

export async function receiveUnit(_prev: ActionState, form: FormData): Promise<ActionState> {
  return post(
    form,
    `/consignments/${required(form, 'consignmentId')}/units`,
    {
      unitNumber: required(form, 'unitNumber'),
      productCode: required(form, 'productCode'),
      supplierProductCode: text(form, 'supplierProductCode'),
      abo: required(form, 'abo'),
      rh: required(form, 'rh'),
      collectedAt: instant(form, 'collectedAt'),
      expiresAt: instant(form, 'expiresAt'),
      volumeMl: int(form, 'volumeMl'),
      locationId: required(form, 'locationId'),
    },
    'Unit received into quarantine.',
  );
}
