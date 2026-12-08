/**
 * Component routes (M3): preparation, labels, processing, release.
 *
 * `unit:release` is the narrowest clinical permission in the system — two
 * roles hold it — and it is a different act from `issuance:authorise`. The
 * route says release; nothing here approves anything.
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { routeBuilder } from '../../core/route.js';
import { IdParams, Instant, OptionalText, Uuid, type ModuleDeps } from '../shared.js';
import * as service from './service.js';

const PrepareBody = z.object({
  components: z
    .array(
      z.object({
        productCode: z.string().trim().min(2).max(24),
        volumeMl: z.number().int().min(1).max(1200).optional(),
        locationId: Uuid,
      }),
    )
    .min(1)
    .max(8),
});

const VerifyLabelBody = z.object({ scanned: z.string().trim().min(4).max(64) });

const ModificationBody = z.object({
  kind: z.enum(['irradiation', 'leucodepletion', 'washing', 'volume_reduction']),
  performedAt: Instant.optional(),
  equipmentId: OptionalText(60),
  method: OptionalText(120),
  notes: OptionalText(1000),
});

const ReleaseBody = z.object({ locationId: Uuid });

export function componentRoutes(deps: ModuleDeps) {
  return (app: FastifyInstance, _options: unknown, done: (error?: Error) => void): void => {
    const route = routeBuilder(app, deps.db);

    route({
      method: 'POST',
      url: '/donations/:id/components',
      permission: 'unit:create',
      params: IdParams,
      body: PrepareBody,
      handler: ({ ctx, params, body }) => service.prepareComponents(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/units/:id/label',
      permission: 'unit:label:print',
      status: 200,
      params: IdParams,
      handler: ({ ctx, params }) => service.printUnitLabel(deps, ctx, params.id),
    });

    route({
      method: 'POST',
      url: '/units/:id/label/verify',
      permission: 'unit:label:print',
      status: 200,
      params: IdParams,
      body: VerifyLabelBody,
      handler: ({ ctx, params, body }) => service.verifyUnitLabel(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/units/:id/modifications',
      permission: 'unit:modify',
      params: IdParams,
      body: ModificationBody,
      handler: ({ ctx, params, body }) => service.recordModification(deps, ctx, params.id, body),
    });

    route({
      method: 'GET',
      url: '/units/:id/release-status',
      permission: 'unit:read',
      params: IdParams,
      handler: ({ ctx, params }) => service.getReleaseStatus(deps, ctx, params.id),
    });

    route({
      method: 'POST',
      url: '/units/:id/release',
      permission: 'unit:release',
      status: 200,
      params: IdParams,
      body: ReleaseBody,
      handler: ({ ctx, params, body }) => service.releaseUnit(deps, ctx, params.id, body),
    });

    done();
  };
}
