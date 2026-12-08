/**
 * Donor routes. Every one declares its permission through `route`, which
 * writes both the registration-time decision and the request-time check.
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { routeBuilder } from '../../core/route.js';
import {
  CalendarDate,
  Decimal,
  IdParams,
  OptionalText,
  PageQuery,
  ReasonText,
  type ModuleDeps,
} from '../shared.js';
import * as service from './service.js';

const SexAtBirth = z.enum(['male', 'female', 'intersex', 'undisclosed']);
const DonorKind = z.enum(['voluntary', 'replacement', 'autologous', 'directed', 'apheresis_panel']);

const RegisterBody = z.object({
  givenName: z.string().trim().min(1).max(100),
  familyName: z.string().trim().min(1).max(100),
  dateOfBirth: CalendarDate,
  sexAtBirth: SexAtBirth,
  kind: DonorKind.default('voluntary'),
  nationalId: z.string().trim().min(3).max(40).optional(),
  phone: z.string().trim().min(5).max(30).optional(),
  email: z.string().trim().email().max(200).optional(),
  address: OptionalText(300),
  occupation: OptionalText(100),
  consentVersion: z.string().trim().min(1).max(40).optional(),
  confirmNotDuplicate: z.boolean().default(false),
});

const ListQuery = PageQuery.extend({ search: z.string().trim().max(100).optional() });

const ConsentBody = z.object({ version: z.string().trim().min(1).max(40) });
const ReasonBody = z.object({ reason: ReasonText });

const DeferBody = z.object({
  reasonCode: z.string().trim().min(2).max(40),
  detail: OptionalText(500),
  startsOn: CalendarDate.optional(),
  endsOn: CalendarDate.optional(),
});

const DeferralParams = z.object({ id: z.string().min(1).max(64), deferralId: z.string().uuid() });

const ScreeningBody = z.object({
  questionnaireVersion: z.string().trim().min(1).max(40),
  answers: z.record(z.union([z.string().max(500), z.number(), z.boolean()])).default({}),
  vitals: z.object({
    haemoglobinGdl: Decimal.nullable().default(null),
    weightKg: Decimal.nullable().default(null),
    temperatureC: Decimal.nullable().default(null),
    pulseBpm: z.number().int().min(20).max(250).nullable().default(null),
    systolicMmHg: z.number().int().min(50).max(300).nullable().default(null),
    diastolicMmHg: z.number().int().min(20).max(200).nullable().default(null),
  }),
  passed: z.boolean(),
  failureReasonCode: z.string().trim().min(2).max(40).optional(),
  notes: OptionalText(1000),
});

export function donorRoutes(deps: ModuleDeps) {
  return (app: FastifyInstance, _options: unknown, done: (error?: Error) => void): void => {
    const route = routeBuilder(app, deps.db);

    route({
      method: 'GET',
      url: '/donors',
      permission: 'donor:read',
      query: ListQuery,
      handler: ({ ctx, query }) => service.listDonors(deps, ctx, query),
    });

    route({
      method: 'GET',
      url: '/donors/:id',
      permission: 'donor:read',
      params: IdParams,
      handler: ({ ctx, params }) => service.getDonor(deps, ctx, params.id),
    });

    route({
      method: 'POST',
      url: '/donors',
      permission: 'donor:create',
      body: RegisterBody,
      handler: ({ ctx, body }) => service.registerDonor(deps, ctx, body),
    });

    route({
      method: 'POST',
      url: '/donors/:id/consent',
      permission: 'donor:update',
      status: 200,
      params: IdParams,
      body: ConsentBody,
      handler: ({ ctx, params, body }) => service.recordConsent(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/donors/:id/consent/withdraw',
      permission: 'donor:update',
      status: 200,
      params: IdParams,
      body: ReasonBody,
      handler: ({ ctx, params, body }) => service.withdrawConsent(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/donors/:id/deferrals',
      permission: 'donor:defer',
      params: IdParams,
      body: DeferBody,
      handler: ({ ctx, params, body }) => service.deferDonor(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/donors/:id/deferrals/:deferralId/lift',
      permission: 'donor:defer',
      status: 200,
      params: DeferralParams,
      body: ReasonBody,
      handler: ({ ctx, params, body }) =>
        service.liftDeferral(deps, ctx, params.id, params.deferralId, body),
    });

    route({
      method: 'POST',
      url: '/donors/:id/screenings',
      permission: 'donor:screen',
      params: IdParams,
      body: ScreeningBody,
      handler: ({ ctx, params, body }) => service.recordScreening(deps, ctx, params.id, body),
    });

    done();
  };
}
