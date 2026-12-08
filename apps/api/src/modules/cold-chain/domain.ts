/**
 * Cold-chain rules. Pure.
 */

export interface ReadingAssessment {
  readonly outOfRange: boolean;
  /** Degrees outside the range; 0 when inside. */
  readonly deviation: number;
}

export function assessReading(temperatureC: number, minC: number, maxC: number): ReadingAssessment {
  if (temperatureC < minC) return { outOfRange: true, deviation: minC - temperatureC };
  if (temperatureC > maxC) return { outOfRange: true, deviation: temperatureC - maxC };
  return { outOfRange: false, deviation: 0 };
}

/**
 * How serious an excursion looks from its worst reading. A starting point for
 * the reviewer, not a disposition: the reviewer decides each unit's fate.
 * More than 2 °C outside the range is treated as high, because at that point
 * red cells approach the temperatures at which bacterial growth and
 * haemolysis begin to matter.
 */
export function excursionSeverity(deviation: number): 'medium' | 'high' | 'critical' {
  if (deviation > 6) return 'critical';
  if (deviation > 2) return 'high';
  return 'medium';
}

export function minutesBetween(from: string, to: string): number {
  return Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 60000));
}

/** A reading may be recorded late, but not from the future and not from long ago. */
export function readingTimeProblem(recordedAt: Date, now: Date): string | null {
  if (recordedAt.getTime() > now.getTime() + 5 * 60_000)
    return 'The reading time is in the future.';
  if (now.getTime() - recordedAt.getTime() > 72 * 3_600_000) {
    return 'The reading is more than 72 hours old; record it through a deviation.';
  }
  return null;
}
