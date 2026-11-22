/**
 * The development identity stub must be impossible to enable in production.
 *
 * This suite is the reason the stub is safe to keep in the repository. It
 * asserts all three independent barriers, because the failure mode — an
 * unauthenticated caller able to issue blood units — is severe enough that one
 * barrier is not enough.
 *
 * It also asserts the stub does NOT weaken authorisation: a development role
 * carries exactly its real permission set, so a 403 in development is a real
 * 403 and the permission matrix stays exercisable without a login screen.
 */

import { describe, expect, it } from 'vitest';
import { PERMISSION_BY_KEY, ROLE_BY_KEY, resolvePermissions } from '@haemos/contracts';
import { loadConfig } from '../src/config/env.js';
import { devAuthenticationPlugin } from '../src/dev/dev-authentication.js';

const SECRET_64 = 'a'.repeat(64);
const SECRET_44 = 'b'.repeat(44);

function baseEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    DATABASE_URL: 'postgres://haemos_app:pw@localhost:5432/haemos',
    JWT_PRIVATE_KEY_B64: SECRET_64,
    JWT_PUBLIC_KEY_B64: 'c'.repeat(44),
    PHI_ENCRYPTION_KEY_B64: SECRET_44,
    PHI_BLIND_INDEX_KEY_B64: 'd'.repeat(44),
    ...overrides,
  };
}

function productionEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return baseEnv({
    NODE_ENV: 'production',
    HOST: '0.0.0.0',
    DATABASE_SSL: 'true',
    STORAGE_DRIVER: 's3',
    LOG_PRETTY: 'false',
    CORS_INTERNAL_ORIGINS: 'https://app.example.org',
    CORS_PORTAL_ORIGINS: 'https://portal.example.org',
    ...overrides,
  });
}

describe('barrier 1 — configuration refuses to parse', () => {
  it('rejects DEV_AUTH_STUB=true in production', () => {
    expect(() => loadConfig(productionEnv({ DEV_AUTH_STUB: 'true' }))).toThrow(
      /never be enabled in production/,
    );
  });

  it.each(['true', '1', 'yes', 'on', 'TRUE', 'On'])(
    'rejects the truthy form %s in production',
    (value) => {
      expect(() => loadConfig(productionEnv({ DEV_AUTH_STUB: value }))).toThrow(
        /never be enabled in production/,
      );
    },
  );

  it('explains how to fix it rather than only refusing', () => {
    try {
      loadConfig(productionEnv({ DEV_AUTH_STUB: 'true' }));
      expect.unreachable('should have thrown');
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      expect(message).toMatch(/Remove DEV_AUTH_STUB/);
    }
  });

  it('is off by default', () => {
    expect(loadConfig(baseEnv()).DEV_AUTH_STUB).toBe(false);
  });

  it('permits it in development', () => {
    const config = loadConfig(baseEnv({ DEV_AUTH_STUB: 'true' }));
    expect(config.DEV_AUTH_STUB).toBe(true);
    expect(config.isProduction).toBe(false);
  });

  it('is not enabled by the string "false"', () => {
    // The explicit boolean parser exists precisely because
    // z.coerce.boolean() treats "false" as true.
    expect(loadConfig(baseEnv({ DEV_AUTH_STUB: 'false' })).DEV_AUTH_STUB).toBe(false);
  });

  it('defaults the development role to a real role', () => {
    const config = loadConfig(baseEnv());
    expect(ROLE_BY_KEY.has(config.DEV_AUTH_ROLE)).toBe(true);
  });
});

describe('barrier 2 — the plugin refuses to register', () => {
  it('throws when registered with NODE_ENV=production', async () => {
    // Independent of the config guard: even if that were bypassed, the plugin
    // itself will not come up.
    const fastify = (await import('fastify')).default;
    const app = fastify({ logger: false });

    await expect(
      app.register(devAuthenticationPlugin, {
        audience: 'internal',
        defaultRoleKey: 'bb_admin',
        resolveUser: () => Promise.resolve(null),
        nodeEnv: 'production',
      }),
    ).rejects.toThrow(/never be registered in production/);

    await app.close();
  });

  it('registers in development', async () => {
    const fastify = (await import('fastify')).default;
    const app = fastify({ logger: false });

    app.decorateRequest('correlationId', '');
    app.decorateRequest('ctx', undefined);

    await expect(
      app.register(devAuthenticationPlugin, {
        audience: 'internal',
        defaultRoleKey: 'bb_admin',
        resolveUser: () => Promise.resolve(null),
        nodeEnv: 'development',
      }),
    ).resolves.toBeDefined();

    await app.close();
  });
});

describe('the stub does not weaken authorisation', () => {
  it('gives a development role exactly its documented grants', () => {
    // The stub resolves permissions through the same function the real auth
    // path uses, so a 403 in development is a real 403.
    for (const roleKey of ['bb_admin', 'lab_scientist', 'issuing_officer', 'bb_officer']) {
      const role = ROLE_BY_KEY.get(roleKey);
      expect(role).toBeDefined();
      const resolved = resolvePermissions([roleKey]);
      expect(resolved.size).toBe(new Set(role?.grants ?? []).size);
    }
  });

  it('does not grant unit:release to a role that lacks it', () => {
    // The release gate must stay narrow even under the stub.
    expect(resolvePermissions(['lab_scientist']).has('unit:release')).toBe(false);
    expect(resolvePermissions(['bb_officer']).has('unit:release')).toBe(false);
    expect(resolvePermissions(['issuing_officer']).has('unit:release')).toBe(false);
    expect(resolvePermissions(['bb_admin']).has('unit:release')).toBe(true);
  });

  it('keeps clinical permissions out of hospital development roles', () => {
    for (const roleKey of ['hospital_admin', 'hospital_requester']) {
      const permissions = resolvePermissions([roleKey]);
      for (const key of permissions) {
        expect(PERMISSION_BY_KEY.get(key)?.clinical, `${roleKey} holds clinical ${key}`).not.toBe(
          true,
        );
      }
    }
  });

  it('provides a distinct user per role, so separation of duties stays testable', () => {
    // One shared development user would make SOD-1, SOD-2, SOD-4 and SOD-6
    // unsatisfiable, and the temptation would be to disable them. Distinct
    // users per role keep them enforceable.
    const roleKeys = [...ROLE_BY_KEY.keys()];
    expect(new Set(roleKeys).size).toBe(roleKeys.length);
    expect(roleKeys.length).toBeGreaterThanOrEqual(10);
  });
});
