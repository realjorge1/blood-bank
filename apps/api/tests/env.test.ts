/**
 * Configuration tests.
 *
 * The important cases are the production guards. The common real-world failure
 * is not a missing secret — that is obvious the first time you start the
 * process — but a development placeholder reaching production, or TLS quietly
 * switched off, or a wildcard CORS origin left behind after debugging.
 */

import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';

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

describe('loadConfig', () => {
  it('accepts a complete development configuration', () => {
    const config = loadConfig(baseEnv());
    expect(config.NODE_ENV).toBe('development');
    // 3001: the web app owns 3000, and both run in development.
    expect(config.PORT).toBe(3001);
    expect(config.isProduction).toBe(false);
  });

  it('reports every problem at once rather than one at a time', () => {
    let message = '';
    try {
      loadConfig({});
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }

    // First-time setup is a guessing game if only the first fault is reported.
    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('JWT_PRIVATE_KEY_B64');
    expect(message).toContain('PHI_ENCRYPTION_KEY_B64');
    expect(message).toContain('.env.example');
  });

  it('rejects a secret that is too short, and says how to generate one', () => {
    expect(() => loadConfig(baseEnv({ PHI_ENCRYPTION_KEY_B64: 'short' }))).toThrow(/openssl rand/);
  });

  it.each([
    'changeme',
    'change-me',
    'CHANGEME_CHANGEME_CHANGEME_CHANGEME_CHANGEME',
    'placeholder-placeholder-placeholder-placeho',
    'your-secret-here-your-secret-here-your-secr',
    'TODO-set-this-TODO-set-this-TODO-set-this-xx',
  ])('rejects the placeholder secret %s', (value) => {
    const padded = value.padEnd(44, 'x');
    expect(() => loadConfig(baseEnv({ PHI_ENCRYPTION_KEY_B64: padded }))).toThrow(/placeholder/);
  });

  it('rejects a non-postgres database url', () => {
    expect(() => loadConfig(baseEnv({ DATABASE_URL: 'mysql://localhost/haemos' }))).toThrow();
  });

  it('splits the CORS origin allowlists', () => {
    const config = loadConfig(
      baseEnv({
        CORS_INTERNAL_ORIGINS: 'http://localhost:5173, http://localhost:5175',
        CORS_PORTAL_ORIGINS: 'http://localhost:5174',
      }),
    );
    expect(config.internalOrigins).toEqual(['http://localhost:5173', 'http://localhost:5175']);
    expect(config.portalOrigins).toEqual(['http://localhost:5174']);
  });
});

describe('production guards', () => {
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

  it('accepts a sound production configuration', () => {
    const config = loadConfig(productionEnv());
    expect(config.isProduction).toBe(true);
  });

  it('rejects a loopback host, which would be unreachable behind the proxy', () => {
    expect(() => loadConfig(productionEnv({ HOST: '127.0.0.1' }))).toThrow(/HOST/);
  });

  it('rejects database TLS being switched off', () => {
    expect(() => loadConfig(productionEnv({ DATABASE_SSL: 'false' }))).toThrow(
      /TLS to the database/,
    );
  });

  it('rejects the development filesystem storage driver', () => {
    expect(() => loadConfig(productionEnv({ STORAGE_DRIVER: 'filesystem' }))).toThrow(
      /development only/,
    );
  });

  it('rejects pretty logging, since logs are consumed as JSON', () => {
    expect(() => loadConfig(productionEnv({ LOG_PRETTY: 'true' }))).toThrow(/pretty logging/);
  });

  it('rejects a plaintext http CORS origin', () => {
    expect(() =>
      loadConfig(productionEnv({ CORS_PORTAL_ORIGINS: 'http://portal.example.org' })),
    ).toThrow(/explicit https origins/);
  });

  it('rejects a wildcard CORS origin', () => {
    expect(() => loadConfig(productionEnv({ CORS_INTERNAL_ORIGINS: '*' }))).toThrow(
      /explicit https origins/,
    );
  });

  it('does not apply production guards in development', () => {
    // Development must stay convenient; the guards are production-only.
    expect(() =>
      loadConfig(baseEnv({ NODE_ENV: 'development', LOG_PRETTY: 'true', DATABASE_SSL: 'false' })),
    ).not.toThrow();
  });
});

describe('bounds', () => {
  it('rejects an access token lifetime longer than an hour', () => {
    expect(() => loadConfig(baseEnv({ ACCESS_TOKEN_TTL_SECONDS: '7200' }))).toThrow();
  });

  it('rejects an out-of-range port', () => {
    expect(() => loadConfig(baseEnv({ PORT: '70000' }))).toThrow();
  });

  it('rejects an implausible failed-login threshold', () => {
    expect(() => loadConfig(baseEnv({ MAX_FAILED_LOGINS: '1' }))).toThrow();
    expect(() => loadConfig(baseEnv({ MAX_FAILED_LOGINS: '500' }))).toThrow();
  });
});
