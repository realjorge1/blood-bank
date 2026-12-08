'use client';

import { DropletIcon, FileXIcon, ShieldOffIcon, StethoscopeIcon, UserPlusIcon } from 'lucide-react';

import {
  deferDonor,
  liftDeferral,
  recordConsent,
  recordDonation,
  recordScreening,
  registerDonor,
  withdrawConsent,
} from '@/lib/data/actions';

import { ActionForm, ChoiceField, Disclosure, Field, TextField } from './action-form';

type Option = { readonly value: string; readonly label: string };

const SEX: readonly Option[] = [
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
  { value: 'intersex', label: 'Intersex' },
  { value: 'undisclosed', label: 'Not disclosed' },
];

export function RegisterDonorForm() {
  return (
    <Disclosure
      summary={
        <>
          <UserPlusIcon className="size-4 text-primary" aria-hidden="true" />
          Register a donor
        </>
      }
    >
      <ActionForm action={registerDonor} submitLabel="Register donor">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field name="givenName" label="Given name" required autoComplete="off" />
          <Field name="familyName" label="Family name" required autoComplete="off" />
          <Field name="dateOfBirth" label="Date of birth" type="date" required />
          <ChoiceField
            name="sexAtBirth"
            label="Sex at birth"
            options={SEX}
            placeholder="Choose"
            required
          />
          <Field
            name="nationalId"
            label="National ID"
            hint="Searched by blind index; stored encrypted."
            autoComplete="off"
          />
          <Field name="phone" label="Phone" type="tel" autoComplete="off" />
          <Field name="email" label="Email" type="email" autoComplete="off" />
          <Field
            name="consentVersion"
            label="Consent form signed"
            placeholder="e.g. CF-2026-1"
            hint="Leave empty if consent was not taken."
          />
        </div>
        <label className="flex items-start gap-2 text-sm text-muted-foreground">
          <input type="checkbox" name="confirmNotDuplicate" className="mt-1" />
          <span>
            I have checked the possible duplicates the system showed, with the donor, and this is a
            different person. Records are never merged automatically.
          </span>
        </label>
      </ActionForm>
    </Disclosure>
  );
}

export function ConsentForm({ donorId }: { readonly donorId: string }) {
  return (
    <ActionForm
      action={recordConsent}
      hidden={{ donorId }}
      submitLabel="Record consent"
      variant="outline"
    >
      <Field
        name="version"
        label="Consent form version signed"
        required
        placeholder="e.g. CF-2026-1"
      />
    </ActionForm>
  );
}

/**
 * A donor may withdraw consent at any time, and the record must take it at
 * once. The confirmation names the donor, because withdrawing the wrong
 * person's consent turns away someone who came to give.
 */
export function WithdrawConsentForm({
  donorId,
  donorNumber,
}: {
  readonly donorId: string;
  readonly donorNumber: string;
}) {
  return (
    <Disclosure
      summary={
        <>
          <FileXIcon className="size-4" aria-hidden="true" />
          Withdraw consent…
        </>
      }
    >
      <ActionForm
        action={withdrawConsent}
        hidden={{ donorId }}
        submitLabel={`Withdraw consent for ${donorNumber}`}
        variant="destructive"
      >
        <p className="text-sm text-muted-foreground">
          No donation can be recorded for this donor until new consent is taken. Donations already
          collected are not changed by this; if the donor asks that one not be used, that is a
          separate discard, decided and recorded on the donation.
        </p>
        <TextField
          name="reason"
          label="What the donor said (for the audit trail)"
          required
          minLength={10}
        />
      </ActionForm>
    </Disclosure>
  );
}

export function DeferForm({
  donorId,
  reasons,
}: {
  readonly donorId: string;
  readonly reasons: readonly Option[];
}) {
  return (
    <Disclosure
      summary={
        <>
          <ShieldOffIcon className="size-4" aria-hidden="true" />
          Defer this donor
        </>
      }
    >
      <ActionForm
        action={deferDonor}
        hidden={{ donorId }}
        submitLabel="Record deferral"
        variant="outline"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <ChoiceField
            name="reasonCode"
            label="Reason"
            options={reasons}
            placeholder="Choose"
            required
          />
          <Field
            name="endsOn"
            label="Deferred until (inclusive)"
            type="date"
            hint="Empty: the reason's standard period."
          />
        </div>
        <Field name="detail" label="Detail" placeholder="e.g. Hb 11.2 g/dL" />
        <TextField name="reason" label="Why (for the audit trail)" required minLength={10} />
      </ActionForm>
    </Disclosure>
  );
}

export function LiftDeferralForm({
  donorId,
  deferralId,
}: {
  readonly donorId: string;
  readonly deferralId: string;
}) {
  return (
    <Disclosure summary="Lift early…">
      <ActionForm
        action={liftDeferral}
        hidden={{ donorId, deferralId }}
        submitLabel="Lift deferral"
        variant="outline"
      >
        <TextField name="reason" label="Why it no longer applies" required minLength={10} />
      </ActionForm>
    </Disclosure>
  );
}

export function ScreeningForm({
  donorId,
  reasons,
}: {
  readonly donorId: string;
  readonly reasons: readonly Option[];
}) {
  return (
    <Disclosure
      summary={
        <>
          <StethoscopeIcon className="size-4 text-primary" aria-hidden="true" />
          Record a screening
        </>
      }
    >
      <ActionForm
        action={recordScreening}
        hidden={{ donorId, questionnaireVersion: 'Q-2026-1' }}
        submitLabel="Record screening"
      >
        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <Field name="haemoglobinGdl" label="Hb (g/dL)" inputMode="decimal" />
          <Field name="weightKg" label="Weight (kg)" inputMode="decimal" />
          <Field name="temperatureC" label="Temp (°C)" inputMode="decimal" />
          <Field name="pulseBpm" label="Pulse" inputMode="numeric" />
          <Field name="systolicMmHg" label="Systolic" inputMode="numeric" />
          <Field name="diastolicMmHg" label="Diastolic" inputMode="numeric" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <ChoiceField
            name="passed"
            label="Your decision"
            options={[
              { value: 'yes', label: 'Passed — may donate' },
              { value: 'no', label: 'Did not pass' },
            ]}
            placeholder="Choose"
            required
          />
          <ChoiceField
            name="failureReasonCode"
            label="If not passed: why"
            options={reasons}
            placeholder="—"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          The system shows findings from the vitals; it does not decide. Your decision is recorded
          as yours.
        </p>
      </ActionForm>
    </Disclosure>
  );
}

export function RecordDonationForm({
  donorId,
  screenings,
  canOverride,
}: {
  readonly donorId: string;
  /** Passed screenings from the last day, newest first. */
  readonly screenings: readonly Option[];
  readonly canOverride: boolean;
}) {
  return (
    <Disclosure
      summary={
        <>
          <DropletIcon className="size-4 text-primary" aria-hidden="true" />
          Record a donation
        </>
      }
    >
      <ActionForm
        action={recordDonation}
        hidden={{ donorId }}
        submitLabel="Start collection — allocate DIN"
      >
        {screenings.length === 0 ? (
          <p className="text-sm text-caution">
            No passed screening in the last 24 hours. Screen the donor first.
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            <ChoiceField name="screeningId" label="Screening" options={screenings} required />
            <ChoiceField
              name="kind"
              label="Collection"
              options={[
                { value: 'whole_blood', label: 'Whole blood' },
                { value: 'apheresis_platelet', label: 'Apheresis platelets' },
                { value: 'apheresis_plasma', label: 'Apheresis plasma' },
              ]}
            />
            <Field name="bagLotNumber" label="Bag lot" />
          </div>
        )}
        {canOverride && (
          <TextField
            name="overrideReason"
            label="Override a deferral or the interval (clinician only)"
            hint="Leave empty unless you are deliberately proceeding despite one. An override opens a quality review."
          />
        )}
      </ActionForm>
    </Disclosure>
  );
}
