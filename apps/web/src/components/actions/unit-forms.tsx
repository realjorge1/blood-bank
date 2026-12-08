'use client';

import {
  ArchiveIcon,
  ArrowRightLeftIcon,
  PrinterIcon,
  ScanLineIcon,
  ShieldAlertIcon,
  Trash2Icon,
  WrenchIcon,
} from 'lucide-react';

import {
  approveDiscard,
  modifyUnit,
  printUnitLabel,
  quarantineUnit,
  recallUnit,
  rejectDiscard,
  relocateUnit,
  releaseUnit,
  requestDiscard,
  verifyUnitLabel,
} from '@/lib/data/actions';

import { ActionForm, ChoiceField, Disclosure, Field, TextField } from './action-form';
import { PrintableLabel } from './printable-label';

type Option = { readonly value: string; readonly label: string };

interface UnitLabelData {
  readonly unitNumber: string;
  readonly barcodeValue: string;
  readonly din: string;
  readonly productName: string;
  readonly group: { readonly abo: string; readonly rh: string } | null;
  readonly expiresAt: string;
  readonly quarantined: boolean;
}

export function UnitLabelForm({
  unitId,
  reprint,
}: {
  readonly unitId: string;
  readonly reprint: boolean;
}) {
  return (
    <ActionForm
      action={printUnitLabel}
      hidden={{ unitId }}
      submitLabel={
        <>
          <PrinterIcon className="size-4" aria-hidden="true" />
          {reprint ? 'Reprint label' : 'Print label'}
        </>
      }
      variant="outline"
      render={(data) => {
        const label = data as UnitLabelData;
        const group =
          label.group === null
            ? 'GROUP NOT DETERMINED'
            : `${label.group.abo} RhD ${label.group.rh.toUpperCase()}`;
        return (
          <PrintableLabel
            barcode={label.barcodeValue}
            eyeReadable={label.din}
            lines={[
              label.productName,
              group,
              `EXP ${label.expiresAt.slice(0, 16).replace('T', ' ')} UTC`,
            ]}
            {...(label.quarantined ? { warning: 'Quarantine — not for transfusion' } : {})}
          />
        );
      }}
    />
  );
}

/**
 * The printed label scanned back. The scan field takes a barcode reader's
 * keystrokes; the server compares it to the record and, for our own labels,
 * checks the check character, so a misread or a swapped label fails here.
 */
export function VerifyLabelForm({ unitId }: { readonly unitId: string }) {
  return (
    <ActionForm
      action={verifyUnitLabel}
      hidden={{ unitId }}
      submitLabel={
        <>
          <ScanLineIcon className="size-4" aria-hidden="true" />
          Verify label
        </>
      }
    >
      <Field
        name="scanned"
        label="Scan the label on the bag"
        required
        autoComplete="off"
        spellCheck={false}
        className="max-w-sm"
        hint="Scan, do not type: the point is to read what is actually on the bag."
      />
    </ActionForm>
  );
}

export function ModifyUnitForm({ unitId }: { readonly unitId: string }) {
  return (
    <Disclosure
      summary={
        <>
          <WrenchIcon className="size-4" aria-hidden="true" />
          Record processing
        </>
      }
    >
      <ActionForm action={modifyUnit} hidden={{ unitId }} submitLabel="Record" variant="outline">
        <ChoiceField
          name="kind"
          label="Process applied"
          options={[
            { value: 'irradiation', label: 'Irradiated' },
            { value: 'leucodepletion', label: 'Leucodepleted' },
            { value: 'washing', label: 'Washed' },
            { value: 'volume_reduction', label: 'Volume reduced' },
          ]}
          placeholder="Choose"
          required
        />
        <p className="text-xs text-muted-foreground">
          Washing shortens the shelf life; the server sets the new expiry. Expiry is never extended.
        </p>
      </ActionForm>
    </Disclosure>
  );
}

/**
 * Release. Shown only when the gate is clear and this person may release —
 * and re-checked by the server and the database at the moment of the write.
 */
export function ReleaseForm({
  unitId,
  stores,
}: {
  readonly unitId: string;
  readonly stores: readonly Option[];
}) {
  return (
    <ActionForm action={releaseUnit} hidden={{ unitId }} submitLabel="Release into stock">
      <ChoiceField
        name="locationId"
        label="Move to (an issuing store)"
        options={stores}
        placeholder="Choose"
        required
        className="max-w-sm"
      />
    </ActionForm>
  );
}

export function RelocateForm({
  unitId,
  stores,
}: {
  readonly unitId: string;
  readonly stores: readonly Option[];
}) {
  return (
    <Disclosure
      summary={
        <>
          <ArrowRightLeftIcon className="size-4" aria-hidden="true" />
          Move
        </>
      }
    >
      <ActionForm
        action={relocateUnit}
        hidden={{ unitId }}
        submitLabel="Move unit"
        variant="outline"
      >
        <ChoiceField name="locationId" label="To" options={stores} placeholder="Choose" required />
        <p className="text-xs text-muted-foreground">
          The store’s temperature range must suit the product.
        </p>
      </ActionForm>
    </Disclosure>
  );
}

export function QuarantineForm({
  unitId,
  stores,
}: {
  readonly unitId: string;
  readonly stores: readonly Option[];
}) {
  return (
    <Disclosure
      summary={
        <>
          <ArchiveIcon className="size-4" aria-hidden="true" />
          Quarantine
        </>
      }
    >
      <ActionForm
        action={quarantineUnit}
        hidden={{ unitId }}
        submitLabel="Quarantine unit"
        variant="outline"
      >
        <ChoiceField
          name="locationId"
          label="Quarantine store"
          options={stores}
          placeholder="Choose"
          required
        />
        <TextField name="reason" label="Why" required minLength={10} />
      </ActionForm>
    </Disclosure>
  );
}

export function RecallForm({ unitId }: { readonly unitId: string }) {
  return (
    <Disclosure
      summary={
        <>
          <ShieldAlertIcon className="size-4" aria-hidden="true" />
          Recall
        </>
      }
    >
      <ActionForm
        action={recallUnit}
        hidden={{ unitId }}
        submitLabel="Recall unit"
        variant="destructive"
      >
        <TextField
          name="reason"
          label="Why (e.g. the supplier’s recall notice)"
          required
          minLength={10}
        />
        <p className="text-xs text-muted-foreground">
          A recalled unit cannot be reserved or issued.
        </p>
      </ActionForm>
    </Disclosure>
  );
}

export function RequestDiscardForm({
  unitId,
  reasons,
}: {
  readonly unitId: string;
  readonly reasons: readonly Option[];
}) {
  return (
    <Disclosure
      summary={
        <>
          <Trash2Icon className="size-4" aria-hidden="true" />
          Request discard
        </>
      }
    >
      <ActionForm
        action={requestDiscard}
        hidden={{ unitId }}
        submitLabel="Request discard"
        variant="outline"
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
        <p className="text-xs text-muted-foreground">
          Somebody else approves a discard. You cannot approve your own request.
        </p>
      </ActionForm>
    </Disclosure>
  );
}

/** Approve or reject. Rendered only for a person who did not request it (SOD-6). */
export function DecideDiscardForms({ discardId }: { readonly discardId: string }) {
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <ActionForm
        action={approveDiscard}
        hidden={{ discardId }}
        submitLabel="Approve discard"
        variant="destructive"
      >
        <TextField name="reason" label="Approval note" required minLength={10} />
      </ActionForm>
      <ActionForm
        action={rejectDiscard}
        hidden={{ discardId }}
        submitLabel="Reject request"
        variant="outline"
      >
        <TextField name="reason" label="Why it should not be discarded" required minLength={10} />
      </ActionForm>
    </div>
  );
}
