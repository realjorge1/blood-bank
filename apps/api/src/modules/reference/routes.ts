/**
 * Who am I, and the facility's reference lists the forms choose from.
 *
 * `/me` tells a screen which acts the caller may attempt, so it can leave out
 * the buttons they cannot use. That is a courtesy: every act is authorised
 * again by the server when it is attempted (RBAC principle P4).
 */

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireFacility } from '../../core/request-context.js';
import { routeBuilder } from '../../core/route.js';
import { withReadOnlyTransaction } from '../../db/client.js';
import type { ModuleDeps } from '../shared.js';

const REASON_DOMAINS = [
  'donor_deferral',
  'donation_discard',
  'unit_discard',
  'override',
  'return_discard',
  'count_variance',
  'recall',
] as const;

export function referenceRoutes(deps: ModuleDeps) {
  return (app: FastifyInstance, _options: unknown, done: (error?: Error) => void): void => {
    const route = routeBuilder(app, deps.db);

    route({
      method: 'GET',
      url: '/me',
      permission: 'facility:read',
      handler: ({ ctx }) =>
        withReadOnlyTransaction(deps.db, ctx, async (tx) => {
          const facility = await tx.query<{ id: string; code: string; name: string }>(
            `SELECT id, code, name FROM facilities WHERE id = $1`,
            [ctx.facilityId],
          );
          return {
            userId: ctx.userId,
            displayName: ctx.displayName,
            roleKeys: [...ctx.roleKeys],
            permissions: [...ctx.permissions].sort(),
            facility: facility.rows[0] ?? null,
            serverTime: new Date().toISOString(),
          };
        }),
    });

    route({
      method: 'GET',
      url: '/reference/products',
      permission: 'facility:read',
      handler: ({ ctx }) =>
        withReadOnlyTransaction(deps.db, ctx, async (tx) => {
          const rows = await tx.query<{
            code: string;
            name: string;
            component: string;
            shelf_life_hours: number;
            min_c: string;
            max_c: string;
          }>(
            `SELECT code, name, component::text AS component, shelf_life_hours,
                    storage_temp_min_c::text AS min_c, storage_temp_max_c::text AS max_c
               FROM blood_products WHERE facility_id = $1 AND is_active
              ORDER BY component, code`,
            [requireFacility(ctx)],
          );
          return rows.rows.map((r) => ({
            code: r.code,
            name: r.name,
            componentClass: r.component,
            shelfLifeHours: r.shelf_life_hours,
            storage: { minC: String(Number(r.min_c)), maxC: String(Number(r.max_c)) },
          }));
        }),
    });

    route({
      method: 'GET',
      url: '/reference/reason-codes',
      permission: 'facility:read',
      query: z.object({ domain: z.enum(REASON_DOMAINS) }),
      handler: ({ ctx, query }) =>
        withReadOnlyTransaction(deps.db, ctx, async (tx) => {
          const rows = await tx.query<{
            code: string;
            label: string;
            deferral_kind: string | null;
            deferral_days: number | null;
          }>(
            `SELECT code, label, deferral_kind::text AS deferral_kind, deferral_days
               FROM reason_codes
              WHERE domain = $1 AND is_active AND (facility_id IS NULL OR facility_id = $2)
              ORDER BY sort_order, label`,
            [query.domain, requireFacility(ctx)],
          );
          return rows.rows.map((r) => ({
            code: r.code,
            label: r.label,
            deferralKind: r.deferral_kind,
            deferralDays: r.deferral_days,
          }));
        }),
    });

    done();
  };
}
