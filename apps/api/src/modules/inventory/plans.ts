import { z } from 'zod';
import { requireFacility, type RequestContext } from '../../core/request-context.js';
import { withTransaction } from '../../db/client.js';
import { writeAudit } from '../../db/audit.js';
import type { ModuleDeps } from '../shared.js';
import { BLOOD_GROUPS } from './domain.js';

const count = z.number().int().nonnegative().max(1000000000);
const model = z.enum([
  'Seasonal naive',
  'Weekday mean',
  'Linear trend + weekday',
  'Gradient boosting',
  'SARIMAX',
  'Random Forest',
]);
export const Scenario = z
  .object({
    cutoff: z.string().datetime({ offset: true }),
    version: z.literal(1),
    source: z.enum(['demo', 'manual', 'csv']),
    leadDays: count.max(7),
    useMinimum: z.boolean(),
    model,
    buffer: count,
    additionalUnits: count,
    activeCategories: count,
    plans: z
      .array(
        z.object({
          group: z.enum(BLOOD_GROUPS),
          component: z.enum(['red_cells', 'plasma', 'platelets', 'whole_blood']),
          available: count,
          shortage: count,
          topUp: count,
          order: count,
          target: count,
          history: z.array(count).min(84).max(730),
          fit: z.object({
            model,
            mae: z.number().finite(),
            bias: z.number().finite(),
            radius: count,
            forecast: z.array(count).length(7),
          }),
          daily: z
            .array(
              z.object({
                date: z.string().regex(/^\d{4}-\d\d-\d\d$/),
                demand: count,
                arrival: count,
                earlyGap: count,
                arrangeBy: z.string().regex(/^\d{4}-\d\d-\d\d$/),
                expired: count,
                remaining: count,
                short: count,
              }),
            )
            .length(7),
        }),
      )
      .min(1)
      .max(32),
  })
  .refine(
    (s) =>
      s.plans.every((p) => p.fit.model === s.model && p.order === p.shortage + p.topUp) &&
      s.plans.reduce((n, p) => n + p.order, 0) === s.additionalUnits,
  );
export const Limits = z.object({
  changes: z.record(
    z.string().regex(/^(A|B|AB|O)[+-](red_cells|plasma|whole_blood|platelets)$/),
    z.number().int().min(0).max(100000).nullable(),
  ),
});
export function saveRun(deps: ModuleDeps, ctx: RequestContext, scenario: z.infer<typeof Scenario>) {
  const facility = requireFacility(ctx);
  return withTransaction(deps.db, ctx, async (tx) => {
    const result = await tx.query<{ id: string }>(
      `INSERT INTO planning_runs(facility_id,user_id,scenario) VALUES($1,$2,$3) RETURNING id`,
      [facility, ctx.userId, JSON.stringify(scenario)],
    );
    const saved = result.rows[0];
    if (!saved) throw new Error('Run was not saved');
    await writeAudit(tx, ctx, {
      action: 'create',
      actionName: 'planning.save',
      entityType: 'planning_run',
      entityId: saved.id,
      changes: { source: scenario.source, model: scenario.model },
    });
    return saved;
  });
}
export function saveLimits(deps: ModuleDeps, ctx: RequestContext, body: z.infer<typeof Limits>) {
  const facility = requireFacility(ctx);
  return withTransaction(deps.db, ctx, async (tx) => {
    const red: Record<string, number | null> = {};
    for (const [key, v] of Object.entries(body.changes))
      if (key.endsWith('red_cells')) red[key.slice(0, -9)] = v;
    await tx.query(
      `UPDATE facilities SET settings=settings || jsonb_build_object(
 'minimumRedCellHoldings',jsonb_strip_nulls(coalesce(settings->'minimumRedCellHoldings','{}') || $2::jsonb),
 'planningLimits',jsonb_strip_nulls(coalesce(settings->'planningLimits','{}') || $3::jsonb))
 WHERE id=$1`,
      [facility, JSON.stringify(red), JSON.stringify(body.changes)],
    );
    await writeAudit(tx, ctx, {
      action: 'update',
      actionName: 'planning.thresholds',
      entityType: 'facility',
      entityId: facility,
      changes: body.changes,
    });
    return { saved: true };
  });
}
