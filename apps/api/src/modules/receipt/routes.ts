/**
 * External receipt routes (M4, FR-RCV).
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { routeBuilder } from '../../core/route.js';
import {
  CalendarDate,
  Decimal,
  IdParams,
  Instant,
  OptionalText,
  ReasonText,
  Uuid,
  type ModuleDeps,
} from '../shared.js';
import * as service from './service.js';

const SupplierBody = z.object({
  code: z.string().trim().min(2).max(24),
  name: z.string().trim().min(2).max(200),
  isbt128FacilityCode: z.string().trim().length(5).optional(),
  licenceNumber: OptionalText(60),
  licenceExpiresOn: CalendarDate.optional(),
  contactName: OptionalText(120),
  contactPhone: OptionalText(40),
  contactEmail: z.string().trim().email().optional(),
});

const SupplierStatusBody = z.object({
  status: z.enum(['active', 'suspended']),
  reason: ReasonText,
});

const ConsignmentBody = z.object({
  supplierId: z.string().min(1).max(64),
  supplierReference: z.string().trim().min(1).max(80),
  documentationReference: z.string().trim().min(1).max(120),
  declaredUnitCount: z.number().int().min(1).max(10_000).optional(),
  transportTemperatureC: Decimal.optional(),
  coldChainAcceptable: z.boolean(),
  coldChainAssessment: OptionalText(1000),
  notes: OptionalText(1000),
});

const ReceiveUnitBody = z.object({
  unitNumber: z.string().trim().min(4).max(48),
  productCode: z.string().trim().min(2).max(24),
  supplierProductCode: OptionalText(24),
  abo: z.enum(['A', 'B', 'AB', 'O']),
  rh: z.enum(['positive', 'negative']),
  collectedAt: Instant,
  expiresAt: Instant,
  volumeMl: z.number().int().min(1).max(1200).optional(),
  locationId: Uuid,
});

export function receiptRoutes(deps: ModuleDeps) {
  return (app: FastifyInstance, _options: unknown, done: (error?: Error) => void): void => {
    const route = routeBuilder(app, deps.db);

    route({
      method: 'GET',
      url: '/suppliers',
      permission: 'supplier:read',
      handler: ({ ctx }) => service.listSuppliers(deps, ctx),
    });

    route({
      method: 'POST',
      url: '/suppliers',
      permission: 'supplier:manage',
      body: SupplierBody,
      handler: ({ ctx, body }) => service.registerSupplier(deps, ctx, body),
    });

    route({
      method: 'POST',
      url: '/suppliers/:id/status',
      permission: 'supplier:manage',
      status: 200,
      params: IdParams,
      body: SupplierStatusBody,
      handler: ({ ctx, params, body }) => service.setSupplierStatus(deps, ctx, params.id, body),
    });

    route({
      method: 'GET',
      url: '/consignments',
      permission: 'unit:read',
      handler: ({ ctx }) => service.listConsignments(deps, ctx),
    });

    route({
      method: 'GET',
      url: '/consignments/:id',
      permission: 'unit:read',
      params: z.object({ id: Uuid }),
      handler: ({ ctx, params }) => service.getConsignment(deps, ctx, params.id),
    });

    route({
      method: 'POST',
      url: '/consignments',
      permission: 'unit:receive:external',
      body: ConsignmentBody,
      handler: ({ ctx, body }) => service.bookConsignment(deps, ctx, body),
    });

    route({
      method: 'POST',
      url: '/consignments/:id/units',
      permission: 'unit:receive:external',
      params: z.object({ id: Uuid }),
      body: ReceiveUnitBody,
      handler: ({ ctx, params, body }) => service.receiveUnit(deps, ctx, params.id, body),
    });

    done();
  };
}
