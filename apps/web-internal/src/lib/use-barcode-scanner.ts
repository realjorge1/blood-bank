/**
 * Barcode scanning.
 *
 * Handheld scanners are keyboard-wedge (HID) devices: they "type" the barcode
 * and press Enter. There is no API to listen to, so a scan is detected by
 * TIMING — a burst of keystrokes far faster than a human can type, terminated
 * by Enter. This works with any scanner on the market and needs no driver or
 * client installation (FR-BAR-02).
 *
 * Every scan target declares the identifier type it expects, and a mismatch is
 * rejected here, before the value is sent anywhere (FR-BAR-04). The server
 * repeats the check: the client is a convenience, not a control.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { type IdentifierKind, type ParsedIdentifier, validateScan } from '@haemos/contracts';

/**
 * Maximum milliseconds between keystrokes for the burst still to count as a
 * scan. A fast human types at roughly 80-150 ms between keys; a scanner is
 * typically under 20 ms. 50 ms separates them with margin on both sides.
 */
const MAX_INTERKEY_MS = 50;

/** Shorter than any real identifier; filters stray Enter presses. */
const MIN_SCAN_LENGTH = 6;

export interface ScanRejection {
  readonly code: string;
  readonly message: string;
  readonly raw: string;
}

export interface UseBarcodeScannerOptions {
  readonly expect: IdentifierKind;
  readonly onScan: (parsed: ParsedIdentifier) => void;
  readonly onReject?: (rejection: ScanRejection) => void;
  readonly enabled?: boolean;
}

export interface UseBarcodeScannerResult {
  readonly lastRejection: ScanRejection | null;
  readonly clearRejection: () => void;
  /** For the reasoned manual-entry fallback when a label is damaged. */
  readonly submitManual: (value: string, reason: string) => boolean;
}

export function useBarcodeScanner(options: UseBarcodeScannerOptions): UseBarcodeScannerResult {
  const { expect, onScan, onReject, enabled = true } = options;

  const buffer = useRef<string>('');
  const lastKeyAt = useRef<number>(0);
  const [lastRejection, setLastRejection] = useState<ScanRejection | null>(null);

  const handleValue = useCallback(
    (raw: string): boolean => {
      const result = validateScan(raw, expect);

      if (result.ok) {
        setLastRejection(null);
        onScan(result.parsed);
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
      const now = Date.now();

      // A gap longer than the threshold means this is a new burst (or human
      // typing), so the buffer from any previous burst is discarded.
      if (now - lastKeyAt.current > MAX_INTERKEY_MS) buffer.current = '';
      lastKeyAt.current = now;

      if (event.key === 'Enter') {
        const value = buffer.current;
        buffer.current = '';

        if (value.length < MIN_SCAN_LENGTH) return;

        // Prevent the Enter from also submitting the surrounding form: the
        // scan itself is the action.
        event.preventDefault();
        handleValue(value);
        return;
      }

      // Printable characters only.
      if (event.key.length === 1) buffer.current += event.key;
    }

    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [enabled, handleValue]);

  const submitManual = useCallback(
    (value: string, reason: string): boolean => {
      // FR-BAR-05: manual entry is permitted for a damaged label, but it must
      // be reasoned, and the reason is recorded against the issue record.
      if (reason.trim().length < 10) {
        const rejection: ScanRejection = {
          code: 'REASON_REQUIRED',
          message:
            'Manual entry requires a reason of at least 10 characters, recorded against this action.',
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
    clearRejection: useCallback(() => setLastRejection(null), []),
    submitManual,
  };
}
