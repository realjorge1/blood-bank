'use client';

import { CheckIcon, FilePenIcon, FlaskConicalIcon, XIcon } from 'lucide-react';

import { amendResult, recordResult, resolveDiscrepancy, verifyResult } from '@/lib/data/actions';

import { ActionForm, ChoiceField, Disclosure, Field, TextField } from './action-form';

const ABO = [
  { value: 'A', label: 'A' },
  { value: 'B', label: 'B' },
  { value: 'AB', label: 'AB' },
  { value: 'O', label: 'O' },
];
const RHD = [
  { value: 'positive', label: 'RhD positive' },
  { value: 'negative', label: 'RhD negative' },
  { value: 'indeterminate', label: 'Indeterminate' },
];
const OUTCOMES = [
  { value: 'non_reactive', label: 'Non-reactive' },
  { value: 'reactive', label: 'Reactive' },
  { value: 'indeterminate', label: 'Indeterminate' },
  { value: 'invalid', label: 'Invalid run' },
];

/**
 * The fields for one result. A grouping is recorded as what the bench SAW —
 * forward group, reverse group, RhD — and the server interprets it; a
 * disagreement is recorded as indeterminate, never resolved by choosing one.
 */
function ResultFields({
  grouping,
  forwardOnly,
}: {
  readonly grouping: boolean;
  readonly forwardOnly: boolean;
}) {
  if (grouping) {
    return (
      <div className="grid gap-3 sm:grid-cols-3">
        <ChoiceField
          name="forwardAbo"
          label="Forward group (cells)"
          options={ABO}
          placeholder="—"
          required
        />
        {!forwardOnly && (
          <ChoiceField
            name="reverseAbo"
            label="Reverse group (plasma)"
            options={ABO}
            placeholder="—"
            required
          />
        )}
        <ChoiceField name="rhD" label="RhD" options={RHD} placeholder="—" required />
        <Field name="assayLot" label="Reagent lot" className="sm:col-span-3" />
      </div>
    );
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <ChoiceField
        name="outcome"
        label="Outcome"
        options={OUTCOMES}
        placeholder="Choose"
        required
      />
      <Field name="assayLot" label="Assay lot" />
    </div>
  );
}

/** Record a result against a donation (or a received unit's confirmatory group). */
export function RecordResultForm({
  subject,
  testCode,
  testName,
  grouping,
}: {
  readonly subject: { readonly donationId: string } | { readonly unitId: string };
  readonly testCode: string;
  readonly testName: string;
  readonly grouping: boolean;
}) {
  const hidden: Record<string, string> =
    'donationId' in subject
      ? { donationId: subject.donationId, testCode }
      : { unitId: subject.unitId, testCode };
  return (
    <Disclosure
      summary={
        <>
          <FlaskConicalIcon className="size-4 text-primary" aria-hidden="true" />
          Record {testName}
        </>
      }
    >
      <ActionForm action={recordResult} hidden={hidden} submitLabel="Record result">
        <ResultFields grouping={grouping} forwardOnly={'unitId' in subject} />
      </ActionForm>
    </Disclosure>
  );
}

/**
 * Verify or reject. Rendered only for a result the person did not record —
 * and refused by the server, and the database, if they did (SOD-1).
 */
export function VerifyResultForms({ resultId }: { readonly resultId: string }) {
  return (
    <div className="flex flex-wrap items-start gap-3">
      <ActionForm
        action={verifyResult}
        hidden={{ resultId, decision: 'verify' }}
        submitLabel={
          <>
            <CheckIcon className="size-4" aria-hidden="true" />
            Verify
          </>
        }
      />
      <Disclosure
        summary={
          <>
            <XIcon className="size-4" aria-hidden="true" />
            Reject…
          </>
        }
        className="min-w-64"
      >
        <ActionForm
          action={verifyResult}
          hidden={{ resultId, decision: 'reject' }}
          submitLabel="Reject result"
          variant="outline"
        >
          <TextField
            name="note"
            label="What is wrong with it"
            required
            minLength={10}
            hint="At least 10 characters. The result stays on record as rejected."
          />
        </ActionForm>
      </Disclosure>
    </div>
  );
}

/** Supersede a result. The original is kept; the correction needs verifying. */
export function AmendResultForm({
  resultId,
  testName,
  grouping,
  forwardOnly,
}: {
  readonly resultId: string;
  readonly testName: string;
  readonly grouping: boolean;
  readonly forwardOnly: boolean;
}) {
  return (
    <Disclosure
      summary={
        <>
          <FilePenIcon className="size-4" aria-hidden="true" />
          Amend {testName}
        </>
      }
    >
      <ActionForm
        action={amendResult}
        hidden={{ resultId }}
        submitLabel="Supersede with this result"
        variant="outline"
      >
        <ResultFields grouping={grouping} forwardOnly={forwardOnly} />
        <TextField
          name="reason"
          label="Reason for the amendment"
          required
          minLength={10}
          hint="Recorded with the amendment and in the audit trail."
        />
      </ActionForm>
    </Disclosure>
  );
}

/** The donor's recorded group was wrong; this donation's group stands. */
export function ResolveDiscrepancyForm({ donationId }: { readonly donationId: string }) {
  return (
    <Disclosure summary="Resolve: the donor’s recorded group was wrong">
      <ActionForm
        action={resolveDiscrepancy}
        hidden={{ donationId }}
        submitLabel="Correct the donor’s recorded group"
        variant="outline"
      >
        <p className="text-sm text-muted-foreground">
          Only if investigation found the HISTORY wrong. If this donation’s grouping is wrong, amend
          the result instead. You may not resolve a discrepancy raised by a grouping you recorded.
        </p>
        <TextField name="reason" label="What the investigation found" required minLength={10} />
      </ActionForm>
    </Disclosure>
  );
}
