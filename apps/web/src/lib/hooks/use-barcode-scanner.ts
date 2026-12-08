'use client';

/**
 * Barcode scanning.
 *
 * Handheld scanners are keyboard-wedge (HID) devices: they "type" the barcode
 * and press Enter. There is no API to listen to, so a scan is detected by
 * TIMING — a burst of keystrokes far faster than a human can type, terminated
 * by Enter. This works with any scanner on the market and needs no driver and
 * no client install.
 *
 * Every scan target declares the identifier kind it expects, and a mismatch is
 * refused here, before the value is sent anywhere. The server repeats the
 * check: the client is a convenience, not a control.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { type IdentifierKind, resolveScan, validateScan } from '@/lib/domain/identifiers';

/**
 * Maximum milliseconds between keystrokes for a burst still to count as a
 * scan. A fast human types at roughly 80–150 ms between keys; a scanner is
 * typically under 20 ms. 50 ms separates them with margin on both sides.
 */
const MAX_INTERKEY_MS = 50;

/** Shorter than any real identifier; filters stray Enter presses. */
const MIN_SCAN_LENGTH = 6;

/** A damaged label may be keyed in, but the reason is recorded with it. */
const MIN_MANUAL_REASON_LENGTH = 10;

export interface ScanRejection {
  readonly code: string;
  readonly message: string;
  readonly raw: string;
}

/**
 * Marks a subtree whose scans belong to it alone.
 *
 * A screen-wide listener (the "scan anything to open it" lookup) must not take
 * a scan meant for a field: scanning a unit into the issue window would
 * otherwise navigate away from the patient it was being checked against. Put
 * this attribute on the field's container and the screen-wide listener stands
 * down while focus is inside it.
 */
export const LOCAL_SCAN_SCOPE_SELECTOR = '[data-scan-scope="local"]';

export interface UseBarcodeScannerOptions {
  /**
   * The identifier kind this target accepts, or `'any'` for a lookup that
   * opens whatever was scanned. `'any'` refuses a value that fits two kinds
   * rather than guessing — see `resolveScan`.
   */
  readonly expect: IdentifierKind | 'any';
  readonly onScan: (value: string, kind: IdentifierKind) => void;
  readonly onReject?: (rejection: ScanRejection) => void;
  readonly enabled?: boolean;
  /** Ignore keystrokes whose target is inside an element matching this selector. */
  readonly ignoreWithin?: string;
}

export interface UseBarcodeScannerResult {
  readonly lastRejection: ScanRejection | null;
  readonly clearRejection: () => void;
  /** The reasoned manual-entry fallback, for a damaged label. */
  readonly submitManual: (value: string, reason: string) => boolean;
}

export function useBarcodeScanner(options: UseBarcodeScannerOptions): UseBarcodeScannerResult {
  const { expect, onScan, onReject, enabled = true, ignoreWithin } = options;

  const buffer = useRef<string>('');
  const lastKeyAt = useRef<number>(0);
  const [lastRejection, setLastRejection] = useState<ScanRejection | null>(null);

  const handleValue = useCallback(
    (raw: string): boolean => {
      const result = expect === 'any' ? resolveScan(raw) : validateScan(raw, expect);

      if (result.ok) {
        setLastRejection(null);
        onScan(result.value, result.kind);
        return true;
      }

      const rejection: ScanRejection = { code: result.code, message: result.message, raw };
      setLastRejection(rejection);
      onReject?.(rejection);
      return false;
    },
    [expect, onScan, onReject],
  );

  useEffect(() => {
    if (!enabled) return;

    function onKeyDown(event: KeyboardEvent): void {
      if (
        ignoreWithin !== undefined &&
        event.target instanceof Element &&
        event.target.closest(ignoreWithin) !== null
      ) {
        return;
      }

      const now = Date.now();

      // A gap longer than the threshold means a new burst (or a human
      // typing), so any previous buffer is discarded.
      if (now - lastKeyAt.current > MAX_INTERKEY_MS) buffer.current = '';
      lastKeyAt.current = now;

      if (event.key === 'Enter') {
        const value = buffer.current;
        buffer.current = '';

        if (value.length < MIN_SCAN_LENGTH) return;

        // Stop the Enter from also submitting the surrounding form: the scan
        // itself is the action.
        event.preventDefault();
        handleValue(value);
        return;
      }

      if (event.key.length === 1) buffer.current += event.key;
    }

    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [enabled, handleValue, ignoreWithin]);

  const submitManual = useCallback(
    (value: string, reason: string): boolean => {
      if (reason.trim().length < MIN_MANUAL_REASON_LENGTH) {
        const rejection: ScanRejection = {
          code: 'REASON_REQUIRED',
          message: `Manual entry needs a reason of at least ${MIN_MANUAL_REASON_LENGTH} characters, recorded against this action.`,
          raw: value,
        };
        setLastRejection(rejection);
        onReject?.(rejection);
        return false;
      }
      return handleValue(value);
    },
    [handleValue, onReject],
  );

  return {
    lastRejection,
    clearRejection: useCallback(() => {
      setLastRejection(null);
    }, []),
    submitManual,
  };
}
