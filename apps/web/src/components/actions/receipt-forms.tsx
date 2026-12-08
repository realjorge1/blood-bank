'use client';

import {
  BuildingIcon,
  PackagePlusIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  TruckIcon,
} from 'lucide-react';

import {
  bookConsignment,
  receiveUnit,
  registerSupplier,
  setSupplierStatus,
} from '@/lib/data/actions';

import { ActionForm, ChoiceField, Disclosure, Field, TextField } from './action-form';

type Option = { readonly value: string; readonly label: string };

export function SupplierForm() {
  return (
    <Disclosure
      summary={
        <>
          <BuildingIcon className="size-4" aria-hidden="true" />
          Register a supplier
        </>
      }
    >
      <ActionForm action={registerSupplier} submitLabel="Register supplier" variant="outline">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field name="code" label="Code" required placeholder="e.g. NBTS-LAG" />
          <Field name="name" label="Name" required />
          <Field
            name="isbt128FacilityCode"
            label="ISBT 128 facility code"
            placeholder="5 characters"
          />
          <Field name="licenceNumber" label="Licence number" />
        </div>
      </ActionForm>
    </Disclosure>
  );
}

/**
 * Suspend a supplier (licence lapsed, a recall under investigation, a failed
 * audit) or reinstate one. Suspension holds every one of its units still in
 * quarantine: the release gate refuses SUPPLIER_NOT_ACTIVE for each. It does
 * NOT reach units already released into stock — that would be a judgement
 * about specific bags, made by quarantining or recalling them.
 */
export function SupplierStatusForm({
  supplierId,
  supplierName,
  status,
}: {
  readonly supplierId: string;
  readonly supplierName: string;
  readonly status: 'active' | 'suspended';
}) {
  const suspending = status === 'active';
  return (
    <Disclosure
      summary={
        suspending ? (
          <>
            <PauseCircleIcon className="size-4" aria-hidden="true" />
            Suspend…
          </>
        ) : (
          <>
            <PlayCircleIcon className="size-4" aria-hidden="true" />
            Reinstate…
          </>
        )
      }
      className="min-w-64"
    >
      <ActionForm
        action={setSupplierStatus}
        hidden={{ supplierId, status: suspending ? 'suspended' : 'active' }}
        submitLabel={suspending ? `Suspend ${supplierName}` : `Reinstate ${supplierName}`}
        variant={suspending ? 'destructive' : 'outline'}
      >
        <p className="text-xs text-muted-foreground">
          {suspending
            ? 'Its units in quarantine cannot be released while it is suspended. Units already in stock are not affected: quarantine or recall those separately if the reason calls for it.'
            : 'Its units in quarantine become releasable again, each still through its own release gate.'}
        </p>
        <TextField name="reason" label="Why (for the audit trail)" required minLength={10} />
      </ActionForm>
    </Disclosure>
  );
}

/**
 * The consignment as it arrived: whose it is, the paperwork, and whether the
 * transport kept it cold. A consignment whose cold chain was not acceptable
 * can be booked in, for the record, but no unit can be received from it.
 */
export function ConsignmentForm({ suppliers }: { readonly suppliers: readonly Option[] }) {
  return (
    <Disclosure
      summary={
        <>
          <TruckIcon className="size-4 text-primary" aria-hidden="true" />
          Book in a consignment
        </>
      }
      defaultOpen={suppliers.length > 0}
    >
      {suppliers.length === 0 ? (
        <p className="text-sm text-caution">
          No active supplier is registered. Register one first.
        </p>
      ) : (
        <ActionForm action={bookConsignment} submitLabel="Book in">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <ChoiceField
              name="supplierId"
              label="Supplier"
              options={suppliers}
              placeholder="Choose"
              required
            />
            <Field name="supplierReference" label="Supplier’s reference" required />
            <Field name="documentationReference" label="Delivery note / documentation" required />
            <Field name="declaredUnitCount" label="Units declared" inputMode="numeric" />
            <Field
              name="transportTemperatureC"
              label="Transport temperature (°C)"
              inputMode="decimal"
            />
            <ChoiceField
              name="coldChainAcceptable"
              label="Cold chain on arrival"
              options={[
                { value: 'yes', label: 'Acceptable' },
                { value: 'no', label: 'Not acceptable' },
              ]}
              placeholder="Choose"
              required
            />
          </div>
          <TextField name="coldChainAssessment" label="Assessment (required if not acceptable)" />
        </ActionForm>
      )}
    </Disclosure>
  );
}

const ABO = ['A', 'B', 'AB', 'O'].map((v) => ({ value: v, label: v }));
const RH = [
  { value: 'positive', label: 'RhD positive' },
  { value: 'negative', label: 'RhD negative' },
];

/**
 * One unit, as its label reads. The group is the SUPPLIER's; the unit stays
 * in quarantine until it is confirmed here by a forward grouping (FR-RCV).
 */
export function ReceiveUnitForm({
  consignmentId,
  products,
  quarantineStores,
}: {
  readonly consignmentId: string;
  readonly products: readonly Option[];
  readonly quarantineStores: readonly Option[];
}) {
  return (
    <Disclosure
      summary={
        <>
          <PackagePlusIcon className="size-4 text-primary" aria-hidden="true" />
          Receive a unit
        </>
      }
      defaultOpen
    >
      <ActionForm
        action={receiveUnit}
        hidden={{ consignmentId }}
        submitLabel="Receive into quarantine"
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field
            name="unitNumber"
            label="Unit number (scan)"
            required
            autoComplete="off"
            spellCheck={false}
            className="lg:col-span-2"
          />
          <ChoiceField
            name="productCode"
            label="Our product"
            options={products}
            placeholder="Choose"
            required
          />
          <Field name="supplierProductCode" label="Supplier’s product code" />
          <ChoiceField name="abo" label="ABO on label" options={ABO} placeholder="—" required />
          <ChoiceField name="rh" label="RhD on label" options={RH} placeholder="—" required />
          <Field name="collectedAt" label="Collected" type="datetime-local" required />
          <Field name="expiresAt" label="Expires (as labelled)" type="datetime-local" required />
          <Field name="volumeMl" label="Volume (mL)" inputMode="numeric" />
          <ChoiceField
            name="locationId"
            label="Quarantine store"
            options={quarantineStores}
            placeholder="Choose"
            required
            className="lg:col-span-3"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          The labelled expiry is kept as given and never extended. The group must be confirmed here
          before release.
        </p>
      </ActionForm>
    </Disclosure>
  );
}
