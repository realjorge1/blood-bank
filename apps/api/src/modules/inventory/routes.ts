/**
 * Inventory routes (M4).
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { routeBuilder } from '../../core/route.js';
import {
  Decimal,
  IdParams,
  OptionalText,
  PageQuery,
  ReasonText,
  Uuid,
  type ModuleDeps,
} from '../shared.js';
import * as service from './service.js';
import { Scenario, Limits, saveRun, saveLimits } from './plans.js';

const UnitStatus = z.enum([
  'in_preparation',
  'quarantined',
  'available',
  'reserved',
  'issued',
  'transfused',
  'returned',
  'in_transit',
  'expired',
  'discarded',
  'recalled',
]);

const UnitQuery = PageQuery.extend({
  status: UnitStatus.optional(),
  component: z
    .enum([
      'whole_blood',
      'red_cells',
      'platelets',
      'plasma',
      'cryoprecipitate',
      'granulocytes',
      'other',
    ])
    .optional(),
  abo: z.enum(['A', 'B', 'AB', 'O']).optional(),
  rh: z.enum(['positive', 'negative']).optional(),
  origin: z.enum(['in_house', 'external']).optional(),
  locationId: Uuid.optional(),
  search: z.string().trim().max(64).optional(),
  expiringWithinHours: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 400)
    .optional(),
});

const LocationBody = z.object({ locationId: Uuid });

/** A trailing window, in days. A year at most: past that it is a report (M9), not a panel. */
const WastageQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

const DiscardBody = z.object({
  reasonCode: z.string().trim().min(2).max(40),
  detail: OptionalText(500),
});

const NewLocationBody = z.object({
  parentId: Uuid.optional(),
  kind: z.enum(['site', 'room', 'device', 'shelf', 'position']),
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(1).max(120),
  deviceKind: z
    .enum([
      'refrigerator',
      'freezer',
      'platelet_incubator',
      'plasma_freezer',
      'transport_box',
      'quarantine_store',
      'other',
    ])
    .optional(),
  tempMinC: Decimal.optional(),
  tempMaxC: Decimal.optional(),
  monitoringIntervalMinutes: z
    .number()
    .int()
    .min(5)
    .max(24 * 60)
    .optional(),
  isQuarantineStore: z.boolean().optional(),
});

export function inventoryRoutes(deps: ModuleDeps) {
  return (app: FastifyInstance, _options: unknown, done: (error?: Error) => void): void => {
    const route = routeBuilder(app, deps.db);
    route({
      method: 'POST',
      url: '/inventory/planning/runs',
      permission: 'inventory:read',
      alsoRequires: ['unit:read'],
      body: Scenario,
      handler: ({ ctx, body }) => saveRun(deps, ctx, body),
    });
    route({
      method: 'POST',
      url: '/inventory/planning/limits',
      permission: 'facility:threshold:manage',
      body: Limits,
      handler: ({ ctx, body }) => saveLimits(deps, ctx, body),
    });

    route({
      method: 'GET',
      url: '/inventory/planning',
      permission: 'inventory:read',
      alsoRequires: ['unit:read'],
      query: WastageQuery,
      handler: ({ ctx, query }) => service.planningSnapshot(deps, ctx, query.days),
    });

    route({
      method: 'GET',
      url: '/units',
      permission: 'unit:read',
      query: UnitQuery,
      handler: ({ ctx, query }) => service.listUnits(deps, ctx, query),
    });

    route({
      method: 'GET',
      url: '/units/:id',
      permission: 'unit:read',
      params: IdParams,
      handler: ({ ctx, params }) => service.getUnit(deps, ctx, params.id),
    });

    route({
      method: 'GET',
      url: '/inventory/summary',
      permission: 'inventory:read',
      handler: ({ ctx }) => service.stockSummary(deps, ctx),
    });

    route({
      method: 'GET',
      url: '/inventory/wastage',
      permission: 'inventory:read',
      query: WastageQuery,
      handler: ({ ctx, query }) => service.wastage(deps, ctx, query.days),
    });

    route({
      method: 'POST',
      url: '/units/:id/relocate',
      permission: 'inventory:move',
      status: 200,
      params: IdParams,
      body: LocationBody,
      handler: ({ ctx, params, body }) => service.relocateUnit(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/units/:id/quarantine',
      permission: 'unit:quarantine',
      status: 200,
      params: IdParams,
      body: LocationBody,
      handler: ({ ctx, params, body }) => service.quarantineUnit(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/units/:id/recall',
      permission: 'unit:recall',
      status: 200,
      params: IdParams,
      handler: ({ ctx, params }) => service.recallUnit(deps, ctx, params.id),
    });

    route({
      method: 'POST',
      url: '/units/:id/discard-requests',
      permission: 'unit:discard:request',
      params: IdParams,
      body: DiscardBody,
      handler: ({ ctx, params, body }) => service.requestDiscard(deps, ctx, params.id, body),
    });

    route({
      method: 'GET',
      url: '/discard-requests',
      permission: 'unit:read',
      handler: ({ ctx }) => service.listPendingDiscards(deps, ctx),
    });

    route({
      method: 'POST',
      url: '/discard-requests/:id/approve',
      permission: 'unit:discard:approve',
      status: 200,
      params: z.object({ id: Uuid }),
      handler: ({ ctx, params }) => service.approveDiscard(deps, ctx, params.id),
    });

    route({
      method: 'POST',
      url: '/discard-requests/:id/reject',
      permission: 'unit:discard:approve',
      status: 200,
      params: z.object({ id: Uuid }),
      body: z.object({ reason: ReasonText }),
      handler: ({ ctx, params, body }) => service.rejectDiscard(deps, ctx, params.id, body),
    });

    route({
      method: 'GET',
      url: '/locations',
      permission: 'inventory:read',
      handler: ({ ctx }) => service.listLocations(deps, ctx),
    });

    route({
      method: 'POST',
      url: '/locations',
      permission: 'facility:location:manage',
      body: NewLocationBody,
      handler: ({ ctx, body }) => service.createLocation(deps, ctx, body),
    });

    done();
  };
}
