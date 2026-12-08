'use client';

import { BoxIcon, HeartPulseIcon, PrinterIcon, Trash2Icon } from 'lucide-react';

import {
  completeDonation,
  discardDonation,
  prepareComponents,
  printDonationLabel,
  recordAdverseReaction,
} from '@/lib/data/actions';

import { ActionForm, ChoiceField, Disclosure, Field, TextField } from './action-form';
import { PrintableLabel } from './printable-label';

type Option = { readonly value: string; readonly label: string };

export function CompleteDonationForm({ donationId }: { readonly donationId: string }) {
  return (
    <ActionForm action={completeDonation} hidden={{ donationId }} submitLabel="Complete collection">
      <Field
        name="volumeMl"
        label="Volume collected (mL)"
        inputMode="numeric"
        required
        className="max-w-48"
      />
    </ActionForm>
  );
}

export function DiscardDonationForm({
  donationId,
  reasons,
}: {
  readonly donationId: string;
  readonly reasons: readonly Option[];
}) {
  return (
    <Disclosure
      summary={
        <>
          <Trash2Icon className="size-4" aria-hidden="true" />
          Discard at collection…
        </>
      }
    >
      <ActionForm
        action={discardDonation}
        hidden={{ donationId }}
        submitLabel="Discard donation"
        variant="destructive"
      >
        <ChoiceField
          name="reasonCode"
          label="Reason"
          options={reasons}
          placeholder="Choose"
          required
        />
        <Field name="detail" label="Detail" />
        <TextField name="reason" label="Why (for the audit trail)" required minLength={10} />
      </ActionForm>
    </Disclosure>
  );
}

/**
 * The common donor complications (haemovigilance categories), plus "other".
 * The API takes any short description; a fixed list keeps the register
 * countable, and "Other" is described in the free text.
 */
const REACTION_TYPES: readonly Option[] = [
  { value: 'Vasovagal reaction', label: 'Vasovagal reaction (faint, dizziness)' },
  { value: 'Haematoma', label: 'Haematoma / bruising' },
  { value: 'Nerve injury or irritation', label: 'Nerve injury or irritation' },
  { value: 'Arterial puncture', label: 'Arterial puncture' },
  { value: 'Citrate reaction', label: 'Citrate reaction (apheresis)' },
  { value: 'Allergic reaction', label: 'Allergic reaction' },
  { value: 'Other', label: 'Other — describe below' },
];

const REACTION_SEVERITIES: readonly Option[] = [
  { value: 'mild', label: 'Mild' },
  { value: 'moderate', label: 'Moderate' },
  { value: 'severe', label: 'Severe' },
  { value: 'life_threatening', label: 'Life-threatening' },
  { value: 'fatal', label: 'Fatal' },
];

/**
 * A reaction belongs to the donation it happened at, whatever became of the
 * bag — a collection stopped for a faint is often discarded, and the faint
 * still has to be on record (and on the donor's history at the next visit).
 */
export function AdverseReactionForm({ donationId }: { readonly donationId: string }) {
  return (
    <Disclosure
      summary={
        <>
          <HeartPulseIcon className="size-4" aria-hidden="true" />
          Record a donor reaction
        </>
      }
    >
      <ActionForm
        action={recordAdverseReaction}
        hidden={{ donationId }}
        submitLabel="Record reaction"
        variant="outline"
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <ChoiceField
            name="reactionType"
            label="Reaction"
            options={REACTION_TYPES}
            placeholder="Choose"
            required
          />
          <ChoiceField
            name="severity"
            label="Severity"
            options={REACTION_SEVERITIES}
            placeholder="Choose"
            required
          />
          <Field name="onsetAt" label="Onset" type="datetime-local" required />
        </div>
        <TextField
          name="description"
          label="What happened"
          required
          minLength={10}
          hint="Signs, timing relative to the needle, and anything the donor reported."
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField name="management" label="Management" hint="What was done, and by whom." />
          <TextField name="outcome" label="Outcome" hint="e.g. recovered at the chair, referred." />
        </div>
      </ActionForm>
    </Disclosure>
  );
}

export function DonationLabelForm({ donationId }: { readonly donationId: string }) {
  return (
    <ActionForm
      action={printDonationLabel}
      hidden={{ donationId }}
      submitLabel={
        <>
          <PrinterIcon className="size-4" aria-hidden="true" />
          Print DIN label
        </>
      }
      variant="outline"
      render={(data) => {
        const label = data as {
          din: string;
          eyeReadable: string;
          kind: string;
          donorNumber: string | null;
        };
        return (
          <PrintableLabel
            barcode={label.din}
            eyeReadable={label.eyeReadable}
            lines={[label.kind.replace(/_/g, ' '), label.donorNumber ?? '']}
          />
        );
      }}
    />
  );
}

/**
 * Prepare components. One row per bag; each goes into a quarantine store
 * whose temperature suits its product — the server refuses anything else.
 */
export function PrepareComponentsForm({
  donationId,
  products,
  quarantineStores,
}: {
  readonly donationId: string;
  readonly products: readonly Option[];
  readonly quarantineStores: readonly Option[];
}) {
  const rows = [0, 1, 2];
  return (
    <Disclosure
      summary={
        <>
          <BoxIcon className="size-4 text-primary" aria-hidden="true" />
          Prepare components
        </>
      }
    >
      <ActionForm
        action={prepareComponents}
        hidden={{ donationId }}
        submitLabel="Prepare into quarantine"
      >
        {rows.map((row) => (
          <div key={row} className="grid gap-3 sm:grid-cols-2">
            <ChoiceField
              name="productCode"
              label={row === 0 ? 'Product' : 'Product (optional)'}
              options={products}
              placeholder="—"
              required={row === 0}
            />
            <ChoiceField
              name="locationId"
              label={row === 0 ? 'Quarantine store' : 'Quarantine store (optional)'}
              options={quarantineStores}
              placeholder="—"
              required={row === 0}
            />
          </div>
        ))}
        <p className="text-xs text-muted-foreground">
          Every bag starts quarantined. Expiry comes from the product’s shelf life, measured from
          collection.
        </p>
      </ActionForm>
    </Disclosure>
  );
}
