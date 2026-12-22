/**
 * The web app's only HTTP client for the API. Server-side only: pages and
 * server actions call it; the browser never talks to the API directly, so no
 * API address, header or identity ever lives in client JavaScript.
 *
 * Identity, while login does not exist: the development identity stub on the
 * API acts as a seeded user per role, chosen by the `X-Dev-Role` header. The
 * role comes from a cookie set by the DEV IDENTITY band. It is not a
 * credential — the API refuses to run the stub in production — and every act
 * is still authorised by the API as that role, so a refusal here is a real
 * refusal.
 */

import { cookies } from 'next/headers';

export const DEV_ROLE_COOKIE = 'haemos_dev_role';
export const DEFAULT_DEV_ROLE = 'bb_admin';

const API_BASE = (process.env['HAEMOS_API_URL'] ?? 'http://127.0.0.1:3001/api/v1').replace(
  /\/$/,
  '',
);

/** A refusal the API gave in words: what is wrong, and what to do. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requiredAction: string | null,
    readonly blockingReasons: readonly string[],
    readonly fieldErrors: Readonly<Record<string, readonly string[]>>,
    readonly details: Readonly<Record<string, unknown>>,
    readonly correlationId: string | null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** The API could not be reached at all. */
export class ApiUnavailable extends Error {
  constructor() {
    super(
      'The HeartBeat API is not answering. Start everything with `npm run dev` (or the API alone with `npm run dev:api`).',
    );
    this.name = 'ApiUnavailable';
  }
}

export async function devRole(): Promise<string> {
  const store = await cookies();
  return store.get(DEV_ROLE_COOKIE)?.value ?? DEFAULT_DEV_ROLE;
}

interface ErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
    fieldErrors?: Record<string, string[]>;
    correlationId?: string;
  };
}

async function send<T>(
  method: 'GET' | 'POST',
  path: string,
  options: {
    readonly body?: unknown;
    readonly reason?: string;
    readonly idempotencyKey?: string;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'x-dev-role': await devRole() };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.reason !== undefined) headers['x-reason'] = options.reason;
  if (options.idempotencyKey !== undefined) headers['idempotency-key'] = options.idempotencyKey;

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      // Clinical state is never served from a cache: a stale "available" is a
      // unit someone else just quarantined.
      cache: 'no-store',
    });
  } catch {
    throw new ApiUnavailable();
  }

  const text = await response.text();
  const parsed: unknown = text === '' ? null : JSON.parse(text);

  if (!response.ok) {
    const envelope = (parsed ?? {}) as ErrorEnvelope;
    const error = envelope.error ?? {};
    const details = error.details ?? {};
    throw new ApiError(
      response.status,
      error.code ?? 'UNKNOWN',
      error.message ?? `The API refused the request (${String(response.status)}).`,
      typeof details['requiredAction'] === 'string' ? details['requiredAction'] : null,
      Array.isArray(details['blockingReasons']) ? (details['blockingReasons'] as string[]) : [],
      error.fieldErrors ?? {},
      details,
      error.correlationId ?? null,
    );
  }

  return parsed as T;
}

export const apiGet = <T>(path: string): Promise<T> => send<T>('GET', path);

export const apiPost = <T>(
  path: string,
  body: unknown,
  options: { readonly reason?: string; readonly idempotencyKey?: string } = {},
): Promise<T> => send<T>('POST', path, { body, ...options });
