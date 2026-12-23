import { demo, local, runtime, sessionCookie } from './runtime';
import { demoRead } from './demo';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

export const DEV_ROLE_COOKIE = 'haemos_dev_role';
export const DEFAULT_DEV_ROLE = 'bb_admin';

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
      'HeartBeat could not reach its data service. Check the server logs and database connection.',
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
  if (demo) {
    if (method !== 'GET')
      throw new ApiError(
        403,
        'DEMO_READ_ONLY',
        'The demo is read-only. No changes were saved.',
        null,
        [],
        {},
        {},
        null,
      );
    const result = demoRead(path);
    if (result === undefined)
      throw new ApiError(404, 'NOT_FOUND', 'Sample record not found.', null, [], {}, {}, null);
    return structuredClone(result) as T;
  }
  const headers: Record<string, string> = {};
  if (local) headers['x-dev-role'] = await devRole();
  else {
    const token = (await cookies()).get(sessionCookie)?.value;
    if (!token && method === 'GET') redirect('/sign-in');
    if (!token)
      throw new ApiError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.', null, [], {}, {}, null);
    headers['authorization'] = 'Bearer ' + token;
  }
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.reason !== undefined) headers['x-reason'] = options.reason;
  if (options.idempotencyKey !== undefined) headers['idempotency-key'] = options.idempotencyKey;

  let response: { status: number; text: string };
  try {
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    const external = local && process.env['HAEMOS_API_URL'];
    if (external) {
      const result = await fetch(external.replace(/\/$/, '') + path, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        cache: 'no-store',
      });
      response = { status: result.status, text: await result.text() };
    } else response = await (await runtime()).request(method, path, headers, body);
  } catch {
    throw new ApiUnavailable();
  }
  const { text } = response;
  if (!local && method === 'GET' && response.status === 401) redirect('/sign-in');
  const parsed: unknown = text === '' ? null : JSON.parse(text);

  if (response.status >= 400) {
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
