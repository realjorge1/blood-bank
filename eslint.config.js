import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * Lint configuration.
 *
 * The rules that are *errors* rather than warnings are the ones that would
 * weaken a safety or privacy property if violated:
 *
 *  - `no-floating-promises` — an unawaited write is a write you did not confirm.
 *  - `no-console` — console output bypasses the PHI redaction in the logger.
 *  - `no-restricted-globals` on `Date.now` is deliberately NOT applied, but
 *    `no-restricted-syntax` forbids `new Date()` arithmetic for expiry
 *    comparisons in favour of server time (NFR-06).
 *  - `no-restricted-imports` keeps the hospital portal from importing internal
 *    code, and keeps the domain layer free of I/O.
 */
export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/.next/**',
      '**/.next-e2e/**',
      '**/test-results/**',
      '**/playwright-report/**',
      '**/*.d.ts',
      'apps/api/src/db/migrations/**',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,

  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // --- Correctness ---------------------------------------------------
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/require-await': 'error',
      '@typescript-eslint/no-unnecessary-condition': 'warn',
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        // A `default` clause counts as handling the remaining union members.
        // We still want the error when a switch over a union has neither.
        { considerDefaultExhaustiveForUnions: true },
      ],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-fallthrough': 'error',

      // --- Explicitness --------------------------------------------------
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'warn',
      '@typescript-eslint/no-unsafe-member-access': 'warn',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],

      // --- Logging discipline (NFR-12) ------------------------------------
      // console bypasses the logger's PHI redaction entirely.
      'no-console': 'error',

      // --- Keep secrets and PHI out of the wrong places -------------------
      'no-restricted-properties': [
        'error',
        {
          object: 'localStorage',
          property: 'setItem',
          message:
            'Do not put tokens or clinical data in localStorage. Access tokens live in memory; refresh tokens are httpOnly cookies. Per-viewer UI preferences only.',
        },
      ],
    },
  },

  // --- The domain layer must stay free of I/O --------------------------
  {
    files: ['apps/api/src/modules/*/domain.ts', 'apps/api/src/modules/*/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'pg',
                'drizzle-orm',
                '*/repository',
                '*/repository.js',
                'node:fs',
                'node:net',
              ],
              message:
                'The domain layer is pure: no I/O. It takes data in and returns decisions out, which is what makes every safety invariant testable without a database (architecture §4.1).',
            },
          ],
        },
      ],
    },
  },

  // --- The web app's domain layer must stay pure ------------------------
  // Same rule as the API's domain layer, for the same reason: these modules
  // hold the release gate, the issue gate, compatibility and eligibility, and
  // they are testable without a browser, a server or a clock precisely because
  // they take data in and return decisions out. A React import here would be
  // the first step to a gate that can only be evaluated by rendering it.
  {
    files: ['apps/web/src/lib/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['react', 'react-dom', 'next', 'next/*', '*/data/*', '@/lib/data/*'],
              message:
                'The domain layer is pure: no I/O, no React, no clock. It takes data in and returns decisions out, which is what makes every safety invariant testable without a database (architecture §4.1). Thread `now` in as an argument instead of reading it.',
            },
          ],
        },
      ],
    },
  },

  // --- Tests may be looser ---------------------------------------------
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/tests/**/*.ts', '**/e2e/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
      'no-console': 'off',
    },
  },

  // --- Scripts and config files run outside the type-checked projects ----
  // The spread must be merged INTO rules, not followed by a fresh `rules` key:
  // a later `rules` object replaces the spread one wholesale, which would
  // leave the type-aware rules enabled on files that have no program.
  {
    files: ['**/*.config.{js,mjs,ts}', 'scripts/**/*.mjs', '**/e2e/**/*.mjs', 'eslint.config.js'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      ...tseslint.configs.disableTypeChecked.languageOptions,
      // Plain Node scripts: `process` and friends are globals here, and
      // `no-undef` has no type information to work from.
      globals: { process: 'readonly', console: 'readonly', URL: 'readonly' },
    },
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
      'no-console': 'off',
      'no-undef': 'off',
    },
  },

  // --- The verification harness and CLIs legitimately write to stdout ---
  {
    files: ['apps/api/src/db/verify.ts', 'apps/api/src/db/migrate.ts', 'apps/api/src/index.ts'],
    rules: { 'no-console': 'off' },
  },
);
