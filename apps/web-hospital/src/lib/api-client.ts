/**
 * The API client.
 *
 * Shared shape between both frontends, with two properties that matter:
 *
 *  1. The access token is held in a module variable — in memory only, never in
 *     `localStorage` or `sessionStorage`. The refresh token is an httpOnly
 *     cookie the browser sends automatically and JavaScript cannot read. An XSS
 *     bug therefore cannot exfiltrate a long-lived credential.
 *
 *  2. Every mutating request carries an idempotency key. A staff member whose
 *     connection drops mid-issue and retries must not issue twice (NFR-04).
 */

import {
  ApiErrorSchema,
  CORRELATION_HEADER,
  IDEMPOTENCY_HEADER,
  type ApiError,
} from '@haemos/contracts';

// The portal reaches ONLY the /portal subtree. Internal routes are not
// registered in that Fastify scope, so they are unreachable from here.
const API_BASE = '/api/v1/portal';

/** In memory only. Dies with the tab, by design. */
let accessToken: string | null = null;
let refreshInFlight: Promise<boolean> | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function hasAccessToken(): boolean {
  return accessToken !== null;
}

export class ApiRequestError extends Error {
  readonly code: string;
  readonly status: number;
  readonly correlationId: string;
  readonly details?: Record<string, unknown>;
  readonly fieldErrors?: Record<string, string[]>;

  constructor(status: number, payload: ApiError) {
    super(payload.error.message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = payload.error.code;
    this.correlationId = payload.error.correlationId;
    if (payload.error.details !== undefined) this.details = payload.error.details;
    if (payload.error.fieldErrors !== undefined) this.fieldErrors = payload.error.fieldErrors;
  }

  /**
   * True when a safety gate refused the operation. The UI renders these
   * differently from faults: they are the system working, and the operator
   * needs the blocking reasons and the required action, not an apology.
   */
  get isSafetyGate(): boolean {
    return this.status === 422;
  }

  get blockingReasons(): string[] {
    const reasons = this.details?.['blockingReasons'];
    return Array.isArray(reasons) ? reasons.map(String) : [];
  }

  get requiredAction(): string | null {
    const action = this.details?.['requiredAction'];
    return typeof action === 'string' ? action : null;
  }
}

export interface RequestOptions {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly body?: unknown;
  readonly query?: Record<string, string | number | boolean | undefined>;
  /** Supply for a mutating request; generated when omitted. */
  readonly idempotencyKey?: string;
  /** Required for actions whose permission is flagged reason-requiring. */
  readonly reason?: string;
  readonly signal?: AbortSignal;
}

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const url = new URL(`${API_BASE}${path}`, window.location.origin);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function newIdempotencyKey(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

/**
 * Refresh the access token using the httpOnly refresh cookie.
 *
 * Deduplicated: several queries failing with 401 at once must trigger ONE
 * refresh, not one each. Concurrent refreshes would rotate the token family
 * against itself and trip the server's reuse detection, logging the user out.
 */
async function refreshAccessToken(): Promise<boolean> {
  refreshInFlight ??= (async () => {
    try {
      const response = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
      });

      if (!response.ok) {
        accessToken = null;
        return false;
      }

      const payload = (await response.json()) as { accessToken?: unknown };
      if (typeof payload.accessToken !== 'string') {
        accessToken = null;
        return false;
      }

      accessToken = payload.accessToken;
      return true;
    } catch {
      accessToken = null;
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

async function parseError(response: Response): Promise<ApiRequestError> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }

  const parsed = ApiErrorSchema.safeParse(payload);

  if (parsed.success) return new ApiRequestError(response.status, parsed.data);

  // A response that is not in the error contract (a proxy error page, a
  // gateway timeout). Surface something honest rather than pretending.
  return new ApiRequestError(response.status, {
    error: {
      code: response.status >= 500 ? 'INTERNAL_ERROR' : 'VALIDATION_FAILED',
      message:
        response.status >= 500
          ? 'The server could not complete the request. Try again, or contact support.'
          : 'The request was rejected.',
      correlationId: response.headers.get(CORRELATION_HEADER) ?? 'unknown',
      timestamp: new Date().toISOString(),
    },
  });
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const isMutating = method !== 'GET';

  const send = async (): Promise<Response> => {
    const headers: Record<string, string> = { accept: 'application/json' };

    if (accessToken !== null) headers['authorization'] = `Bearer ${accessToken}`;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (isMutating) {
      headers[IDEMPOTENCY_HEADER] = options.idempotencyKey ?? newIdempotencyKey();
    }
    if (options.reason !== undefined) headers['x-reason'] = options.reason;

    return fetch(buildUrl(path, options.query), {
      method,
      headers,
      credentials: 'include',
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
  };

  let response = await send();

  // One transparent refresh-and-retry on 401. Retried with the SAME
  // idempotency key where one was supplied, so a retry cannot double-apply.
  if (response.status === 401 && (await refreshAccessToken())) {
    response = await send();
  }

  if (!response.ok) throw await parseError(response);

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export const api = {
  get: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'GET' }),
  post: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'POST', body }),
  patch: <T>(path: string, body?: unknown, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'PATCH', body }),
  delete: <T>(path: string, options?: Omit<RequestOptions, 'method' | 'body'>) =>
    apiRequest<T>(path, { ...options, method: 'DELETE' }),
};
