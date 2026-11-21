/**
 * Pagination and common envelope shapes.
 *
 * Cursor pagination is the default rather than offset pagination: operational
 * lists (stock, requests, movements) are large, continuously changing and
 * usually read newest-first, which is exactly the case where an offset shifts
 * under the reader and silently skips or repeats rows.
 */

import { z } from 'zod';

export const MAX_PAGE_SIZE = 200;
export const DEFAULT_PAGE_SIZE = 50;

export const CursorPageQuerySchema = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
  order: z.enum(['asc', 'desc']).default('desc'),
});

export type CursorPageQuery = z.infer<typeof CursorPageQuerySchema>;

export function cursorPageSchema<T extends z.ZodTypeAny>(item: T) {
  return z.object({
    data: z.array(item),
    page: z.object({
      nextCursor: z.string().nullable(),
      hasMore: z.boolean(),
      limit: z.number().int(),
    }),
  });
}

export interface CursorPage<T> {
  data: T[];
  page: { nextCursor: string | null; hasMore: boolean; limit: number };
}

/** Every mutating endpoint accepts this header (NFR-04). */
export const IDEMPOTENCY_HEADER = 'idempotency-key';
export const CORRELATION_HEADER = 'x-correlation-id';

export const IdempotencyKeySchema = z
  .string()
  .min(8)
  .max(255)
  .regex(/^[A-Za-z0-9_-]+$/, 'idempotency key must be URL-safe');

/**
 * Advisory responses carry this flag. Suggestion endpoints (expiry-based issue
 * ordering, shortage warnings) are read-only and cannot change state: a human
 * acts on them. See architecture §9.3.
 */
export const AdvisoryEnvelopeSchema = z.object({
  advisory: z.literal(true),
  generatedAt: z.string().datetime(),
  basis: z.string(),
});
