/**
 * Scheduled jobs, run in-process on an interval.
 *
 * Only one so far: the expiry sweep. Its FAILURE must be loud (roadmap M4): a
 * sweep that silently stops leaves expired units showing as available, which
 * is a patient-safety problem that looks like nothing at all. So it alerts on
 * an error, on a run still going when the next is due, and on the absence of
 * a completed run — not merely on a thrown exception.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from './config/env.js';
import type { Database } from './db/database.js';
import { runExpirySweep } from './modules/inventory/expiry.js';

export interface JobState {
  lastCompletedAt: Date | null;
  lastExpired: number;
  running: boolean;
}

export const jobState: JobState = { lastCompletedAt: null, lastExpired: 0, running: false };

export function startScheduledJobs(deps: {
  readonly db: Database;
  readonly config: AppConfig;
  readonly log: FastifyBaseLogger;
}): () => void {
  const intervalMs = deps.config.EXPIRY_SWEEP_INTERVAL_SECONDS * 1000;
  const startedAt = Date.now();

  const tick = async (): Promise<void> => {
    // Watchdog first: three missed intervals with no completed run is an
    // incident whatever the reason.
    const lastGood = jobState.lastCompletedAt?.getTime() ?? startedAt;
    if (Date.now() - lastGood > intervalMs * 3) {
      deps.log.error(
        { lastCompletedAt: jobState.lastCompletedAt?.toISOString() ?? null },
        'EXPIRY SWEEP OVERDUE — no completed run in three intervals; expired units may be shown as available',
      );
    }

    if (jobState.running) {
      deps.log.error('expiry sweep still running from the previous interval; skipping this tick');
      return;
    }

    jobState.running = true;
    try {
      const outcome = await runExpirySweep(deps.db);
      jobState.lastCompletedAt = new Date(outcome.completedAt);
      jobState.lastExpired = outcome.expired;
      if (outcome.expired > 0) {
        deps.log.info(
          { expired: outcome.expired, correlationId: outcome.correlationId },
          'expiry sweep',
        );
      }
    } catch (error) {
      deps.log.error(
        { err: error },
        'EXPIRY SWEEP FAILED — expired units may be shown as available',
      );
    } finally {
      jobState.running = false;
    }
  };

  void tick();
  const timer = setInterval(() => {
    void tick();
  }, intervalMs);

  return () => {
    clearInterval(timer);
  };
}
