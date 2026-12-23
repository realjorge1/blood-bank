import 'server-only';
import { integrated } from '@haemos/api/dist/integrated.js';

export const local = process.env.NODE_ENV === 'development' && !process.env['VERCEL'];
export const sessionCookie = '__Host-heartbeat';
const state = globalThis as typeof globalThis & { heartbeat?: ReturnType<typeof integrated> };
export function runtime() {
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
export function configured() {
  return [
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
  ].every((key) => !!process.env[key]);
}
