/**
 * Stock count routes (FR-INV-08).
 *
 * Counting is `inventory:count`. Reconciling is `inventory:count:reconcile`,
 * which is reason-requiring: the reason IS the reconciliation note, carried in
 * the X-Reason header like every other reasoned act, and stored on the count.
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { routeBuilder } from '../../core/route.js';
import { IdParams, OptionalText, ReasonText, Uuid, type ModuleDeps } from '../shared.js';
import * as service from './service.js';

const StartBody = z.object({
  /** Omitted: count the whole facility. */
  scopeLocationId: Uuid.optional(),
});

const ScanBody = z.object({
  scanned: z.string().trim().min(1).max(64),
  /** Where the bag is, as the counter stands at it. */
  locationId: Uuid,
  /** Required by the service for anything but a clean match. */
  note: OptionalText(1000),
});

const CompleteBody = z.object({
  /** Required by the service when expected bags were not scanned. */
  missingNote: OptionalText(1000),
});

const AbandonBody = z.object({ reason: ReasonText });

export function stockCountRoutes(deps: ModuleDeps) {
  return (app: FastifyInstance, _options: unknown, done: (error?: Error) => void): void => {
    const route = routeBuilder(app, deps.db);

    route({
      method: 'GET',
      url: '/stock-counts',
      permission: 'inventory:read',
      handler: ({ ctx }) => service.listCounts(deps, ctx),
    });

    route({
      method: 'GET',
      url: '/stock-counts/:id',
      permission: 'inventory:read',
      params: IdParams,
      handler: ({ ctx, params }) => service.getCount(deps, ctx, params.id),
    });

    route({
      method: 'POST',
      url: '/stock-counts',
      permission: 'inventory:count',
      body: StartBody,
      handler: ({ ctx, body }) => service.startCount(deps, ctx, body),
    });

    route({
      method: 'POST',
      url: '/stock-counts/:id/lines',
      permission: 'inventory:count',
      params: IdParams,
      body: ScanBody,
      handler: ({ ctx, params, body }) => service.recordScan(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/stock-counts/:id/complete',
      permission: 'inventory:count',
      status: 200,
      params: IdParams,
      body: CompleteBody,
      handler: ({ ctx, params, body }) => service.completeCount(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/stock-counts/:id/reconcile',
      permission: 'inventory:count:reconcile',
      status: 200,
      params: IdParams,
      handler: ({ ctx, params }) => service.reconcileCount(deps, ctx, params.id),
    });

    route({
      method: 'POST',
      url: '/stock-counts/:id/abandon',
      permission: 'inventory:count',
      status: 200,
      params: IdParams,
      body: AbandonBody,
      handler: ({ ctx, params, body }) => service.abandonCount(deps, ctx, params.id, body),
    });

    done();
  };
}
