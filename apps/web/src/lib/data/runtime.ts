import 'server-only';
import { integrated } from '@haemos/api/dist/integrated.js';

export const local = process.env.NODE_ENV === 'development' && !process.env['VERCEL'];
export const sessionCookie = '__Host-heartbeat';
const state = globalThis as typeof globalThis & { heartbeat?: ReturnType<typeof integrated> };
export function runtime() {
  if (demo) throw new Error('Demo mode has no database connection');
  return (state.heartbeat ??= integrated().catch((error: unknown) => {
    delete state.heartbeat;
    process.stderr.write(
      'HeartBeat initialization failed: ' +
        (error instanceof Error ? error.name : 'Unknown error') +
        '\n',
    );
    throw error;
  }));
}
const required = [
  'DATABASE_URL',
  'JWT_PRIVATE_KEY_B64',
  'JWT_PUBLIC_KEY_B64',
  'PHI_ENCRYPTION_KEY_B64',
  'PHI_BLIND_INDEX_KEY_B64',
  'WEB_SESSION_SECRET',
  'OIDC_ISSUER',
  'OIDC_CLIENT_ID',
  'OIDC_CLIENT_SECRET',
  'OIDC_STAFF',
  'APP_ORIGIN',
  'CRON_SECRET',
];
export function configured() {
  return required.every((key) => !!process.env[key]);
}

// A partially configured deployment stays locked. Never substitute demo
// records on a connection, authentication or authorization failure.
export const demo =
  !local &&
  (process.env['HAEMOS_DEMO'] ?? process.env['VERCEL']) === '1' &&
  required.every((key) => process.env[key] === undefined);
