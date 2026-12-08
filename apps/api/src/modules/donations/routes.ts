/**
 * Donation routes (M2).
 *
 * Adverse reactions and labels ride on donation:create: they are recorded by
 * the person at the chair, as part of the same act of collecting.
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { routeBuilder } from '../../core/route.js';
import {
  CalendarDate,
  IdParams,
  Instant,
  OptionalText,
  PageQuery,
  ReasonText,
  Uuid,
  type ModuleDeps,
} from '../shared.js';
import * as service from './service.js';

const DonationKind = z.enum([
  'whole_blood',
  'apheresis_platelet',
  'apheresis_plasma',
  'apheresis_red_cell',
  'autologous',
  'therapeutic',
]);

const CreateBody = z.object({
  donorId: Uuid,
  kind: DonationKind.default('whole_blood'),
  screeningId: Uuid,
  collectionStartedAt: Instant.optional(),
  bagLotNumber: OptionalText(60),
  bagExpiryDate: CalendarDate.optional(),
  anticoagulant: OptionalText(40),
  venepunctureSite: OptionalText(40),
  notes: OptionalText(1000),
  override: z.object({ reason: ReasonText }).optional(),
});

const CompleteBody = z.object({
  volumeMl: z.number().int().min(1).max(1200),
  collectionEndedAt: Instant.optional(),
  attempts: z.number().int().min(1).max(5).optional(),
});

const DiscardBody = z.object({
  reasonCode: z.string().trim().min(2).max(40),
  detail: OptionalText(500),
});

const ReactionBody = z.object({
  reactionType: z.string().trim().min(2).max(80),
  severity: z.enum(['mild', 'moderate', 'severe', 'life_threatening', 'fatal']),
  onsetAt: Instant,
  description: ReasonText,
  management: OptionalText(1000),
  outcome: OptionalText(500),
});

const ListQuery = PageQuery.extend({
  status: z
    .enum(['in_progress', 'collected', 'in_processing', 'processed', 'discarded'])
    .optional(),
  donorId: Uuid.optional(),
});

export function donationRoutes(deps: ModuleDeps) {
  return (app: FastifyInstance, _options: unknown, done: (error?: Error) => void): void => {
    const route = routeBuilder(app, deps.db);

    route({
      method: 'GET',
      url: '/donations',
      permission: 'donation:read',
      query: ListQuery,
      handler: ({ ctx, query }) => service.listDonations(deps, ctx, query),
    });

    route({
      method: 'GET',
      url: '/donations/:id',
      permission: 'donation:read',
      params: IdParams,
      handler: ({ ctx, params }) => service.getDonation(deps, ctx, params.id),
    });

    route({
      method: 'POST',
      url: '/donations',
      permission: 'donation:create',
      body: CreateBody,
      handler: ({ ctx, body }) => service.createDonation(deps, ctx, body),
    });

    route({
      method: 'POST',
      url: '/donations/:id/complete',
      permission: 'donation:create',
      status: 200,
      params: IdParams,
      body: CompleteBody,
      handler: ({ ctx, params, body }) => service.completeDonation(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/donations/:id/discard',
      permission: 'donation:discard',
      status: 200,
      params: IdParams,
      body: DiscardBody,
      handler: ({ ctx, params, body }) => service.discardDonation(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/donations/:id/adverse-reactions',
      permission: 'donation:create',
      params: IdParams,
      body: ReactionBody,
      handler: ({ ctx, params, body }) => service.recordAdverseReaction(deps, ctx, params.id, body),
    });

    route({
      method: 'POST',
      url: '/donations/:id/label',
      permission: 'donation:create',
      status: 200,
      params: IdParams,
      handler: ({ ctx, params }) => service.printDonationLabel(deps, ctx, params.id),
    });

    done();
  };
}
