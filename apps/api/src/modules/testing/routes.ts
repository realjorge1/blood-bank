/**
 * Testing routes (M3).
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { routeBuilder } from '../../core/route.js';
import { IdParams, Instant, OptionalText, Uuid, type ModuleDeps } from '../shared.js';
import { MARKER_OUTCOMES } from './domain.js';
import * as service from './service.js';

const Abo = z.enum(['A', 'B', 'AB', 'O']);

const Grouping = z.object({
  forwardAbo: Abo.nullable(),
  reverseAbo: Abo.nullable().default(null),
  rhD: z.enum(['positive', 'negative', 'indeterminate']).nullable(),
});

const ResultFields = {
  outcome: z.enum(MARKER_OUTCOMES).optional(),
  grouping: Grouping.optional(),
  assayName: OptionalText(80),
  assayLot: OptionalText(60),
  analyserId: OptionalText(60),
  testedAt: Instant.optional(),
};

const RecordBody = z.object({
  donationId: Uuid.optional(),
  unitId: z.string().min(1).max(64).optional(),
  testCode: z.string().trim().min(2).max(32),
  ...ResultFields,
});

const VerifyBody = z.object({
  decision: z.enum(['verify', 'reject']),
  note: OptionalText(1000),
});

const AmendBody = z.object(ResultFields);

export function testingRoutes(deps: ModuleDeps) {
  return (app: FastifyInstance, _options: unknown, done: (error?: Error) => void): void => {
    const route = routeBuilder(app, deps.db);

    route({
      method: 'GET',
      url: '/testing/assays',
      permission: 'test:panel:read',
      handler: ({ ctx }) => service.listAssays(deps, ctx),
    });

    route({
      method: 'GET',
      url: '/testing/worklist',
      permission: 'test:read',
      handler: ({ ctx }) => service.verificationWorklist(deps, ctx),
    });

    route({
      method: 'GET',
      url: '/donations/:id/testing',
      permission: 'test:read',
      params: IdParams,
      handler: ({ ctx, params }) => service.donationTesting(deps, ctx, params.id),
    });

    route({
      method: 'GET',
      url: '/units/:id/testing',
      permission: 'test:read',
      params: IdParams,
      handler: ({ ctx, params }) => service.unitTesting(deps, ctx, params.id),
    });

    route({
      method: 'POST',
      url: '/test-results',
      permission: 'test:record',
      body: RecordBody,
      handler: ({ ctx, body }) => service.recordResult(deps, ctx, body),
    });

    route({
      method: 'POST',
      url: '/test-results/:id/verify',
      permission: 'test:verify',
      status: 200,
      params: IdParams,
      body: VerifyBody,
      handler: ({ ctx, params, body }) => service.verifyResult(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/test-results/:id/amend',
      permission: 'test:amend',
      params: IdParams,
      body: AmendBody,
      handler: ({ ctx, params, body }) => service.amendResult(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/donations/:id/group-discrepancy/resolve',
      permission: 'test:amend',
      status: 200,
      params: IdParams,
      handler: ({ ctx, params }) => service.resolveGroupDiscrepancy(deps, ctx, params.id),
    });

    done();
  };
}
