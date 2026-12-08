/**
 * Cold-chain routes (M4).
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { routeBuilder } from '../../core/route.js';
import { Decimal, Instant, OptionalText, ReasonText, Uuid, type ModuleDeps } from '../shared.js';
import * as service from './service.js';

const ReadingBody = z.object({
  temperatureC: Decimal,
  recordedAt: Instant.optional(),
  notes: OptionalText(500),
});

const DispositionBody = z.object({
  disposition: z.enum(['retained', 'quarantined_pending_test', 'discarded']),
  reason: ReasonText,
  quarantineLocationId: Uuid.optional(),
  discardReasonCode: z.string().trim().min(2).max(40).optional(),
});

const CloseBody = z.object({
  rootCause: ReasonText,
  correctiveAction: z.string().trim().min(5).max(2000),
});

export function coldChainRoutes(deps: ModuleDeps) {
  return (app: FastifyInstance, _options: unknown, done: (error?: Error) => void): void => {
    const route = routeBuilder(app, deps.db);

    route({
      method: 'POST',
      url: '/locations/:id/temperature-readings',
      permission: 'temperature:record',
      params: z.object({ id: Uuid }),
      body: ReadingBody,
      handler: ({ ctx, params, body }) => service.recordReading(deps, ctx, params.id, body),
    });

    route({
      method: 'GET',
      url: '/locations/:id/temperature-readings',
      permission: 'temperature:read',
      params: z.object({ id: Uuid }),
      handler: ({ ctx, params }) => service.recentReadings(deps, ctx, params.id),
    });

    route({
      method: 'GET',
      url: '/excursions',
      permission: 'temperature:read',
      query: z.object({ open: z.enum(['true', 'false']).optional() }),
      handler: ({ ctx, query }) =>
        service.listExcursions(deps, ctx, { open: query.open === 'true' }),
    });

    route({
      method: 'GET',
      url: '/excursions/:id',
      permission: 'temperature:read',
      params: z.object({ id: Uuid }),
      handler: ({ ctx, params }) => service.getExcursion(deps, ctx, params.id),
    });

    route({
      method: 'POST',
      url: '/excursions/:id/units/:unitId/disposition',
      permission: 'temperature:excursion:review',
      status: 200,
      params: z.object({ id: Uuid, unitId: z.string().min(1).max(64) }),
      body: DispositionBody,
      handler: ({ ctx, params, body }) =>
        service.dispositionUnit(deps, ctx, params.id, params.unitId, body),
    });

    route({
      method: 'POST',
      url: '/excursions/:id/close',
      permission: 'temperature:excursion:review',
      status: 200,
      params: z.object({ id: Uuid }),
      body: CloseBody,
      handler: ({ ctx, params, body }) => service.closeExcursion(deps, ctx, params.id, body),
    });

    done();
  };
}
