/**
 * Where a scanned or typed identifier opens.
 *
 * The bench works by scanning: a label is read, and the screen for that thing
 * should be in front of the reader without a menu in between. This maps a
 * resolved identifier to its screen.
 *
 * Validation is NOT done here. `resolveScan` has already decided the kind and
 * checked the check character; this module only knows routes. A value that
 * failed there never reaches a route, so a misread label cannot open a real
 * but different record.
 *
 * A kind with no screen in this build is refused in words, saying where to go
 * instead. It is not routed to the nearest list page: landing on "Requests"
 * after scanning a wristband would look like the scan had been understood.
 */

import { IDENTIFIER_KIND_LABELS, type IdentifierKind, resolveScan } from '@/lib/domain/identifiers';

export type ScanDestination =
  | {
      readonly ok: true;
      readonly kind: IdentifierKind;
      readonly value: string;
      readonly href: string;
      /** What opening it will show, in the reader's words. */
      readonly label: string;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      /**
       * True when the value was valid and simply has no screen here, as
       * opposed to a misread or malformed scan. The first is information;
       * the second means the label must be scanned again.
       */
      readonly valid: boolean;
    };

/** Where to go instead, for a kind this build has no screen for. */
const NO_SCREEN_HINTS: Readonly<Partial<Record<IdentifierKind, string>>> = {
  patient: 'Patients arrive with requests, in module M6.',
  sample: 'Samples arrive with requests, in module M6.',
  issuance: 'Issue arrives with module M6.',
  location: 'Storage devices and their readings are under Cold chain.',
  transfer: 'Transfers between facilities are not built yet.',
};

export function scanDestination(raw: string): ScanDestination {
  const resolved = resolveScan(raw);

  if (!resolved.ok) {
    return { ok: false, code: resolved.code, message: resolved.message, valid: false };
  }

  const { kind, value } = resolved;
  const segment = encodeURIComponent(value);

  switch (kind) {
    case 'unit':
      return { ok: true, kind, value, href: `/inventory/${segment}`, label: 'Open blood unit' };
    case 'donor':
      return { ok: true, kind, value, href: `/donors/${segment}`, label: 'Open donor' };
    case 'request':
      // Requests are M6. The screen says so for this number; it is not a
      // 404, which would read as "no such request".
      return { ok: true, kind, value, href: `/requests/${segment}`, label: 'Open request' };
    case 'donation':
      return { ok: true, kind, value, href: `/donations/${segment}`, label: 'Open donation' };
    case 'patient':
    case 'sample':
    case 'issuance':
    case 'location':
    case 'transfer':
      return {
        ok: false,
        code: 'NO_SCREEN_FOR_KIND',
        valid: true,
        message:
          `That is a valid ${IDENTIFIER_KIND_LABELS[kind]}, but no screen in this build opens one. ${NO_SCREEN_HINTS[kind] ?? ''}`.trim(),
      };
  }
}
