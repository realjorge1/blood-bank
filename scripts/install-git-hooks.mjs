/**
 * Installs the repository's git hooks.
 *
 * Deliberately a plain script with no dependency: a hook manager is one more
 * thing to install, configure and keep current, and all we need is two files
 * copied into .git/hooks.
 *
 * Exits 0 in every non-fatal case (not a git repository, hooks directory
 * missing, CI). A failed hook install must never block `npm install`.
 */

import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PRE_COMMIT = `#!/bin/sh
# Haemos pre-commit hook — installed by scripts/install-git-hooks.mjs

set -e

# 1. Refuse to commit an environment file. The .gitignore covers this, but a
#    forced add would slip through, and a committed secret must be rotated
#    rather than merely reverted.
staged=$(git diff --cached --name-only --diff-filter=ACM)

for file in $staged; do
  case "$file" in
    .env|.env.*)
      if [ "$file" != ".env.example" ]; then
        echo "refusing to commit $file — environment files must never be committed" >&2
        exit 1
      fi
      ;;
    *.pem|*.key|*.p12|*.pfx)
      echo "refusing to commit $file — key material must never be committed" >&2
      exit 1
      ;;
  esac
done

# 2. Refuse to commit an edit to a migration that has already been applied
#    anywhere. Migrations are immutable once released; the runner enforces this
#    at deploy time, and catching it here saves a broken deployment.
for file in $staged; do
  case "$file" in
    apps/api/src/db/migrations/*.sql)
      if git rev-parse --verify HEAD >/dev/null 2>&1; then
        if git diff --cached --diff-filter=M --name-only HEAD -- "$file" | grep -q .; then
          echo "warning: $file is an existing migration being modified." >&2
          echo "         Migrations are immutable once applied. Add a new one instead" >&2
          echo "         unless this migration has never left your machine." >&2
        fi
      fi
      ;;
  esac
done

exit 0
`;

const PRE_PUSH = `#!/bin/sh
# Haemos pre-push hook — installed by scripts/install-git-hooks.mjs
#
# Runs the fast checks. The full test suite runs in CI; this is the subset
# worth waiting a few seconds for before a push.

set -e

echo "running typecheck ..."
npm run typecheck --silent

echo "running tests ..."
npm test --silent

exit 0
`;

function main() {
  const gitDir = join(process.cwd(), '.git');

  if (!existsSync(gitDir)) {
    // Not a git repository (fresh clone of a tarball, or a CI checkout that
    // strips .git). Nothing to do.
    return;
  }

  if (process.env.CI) return;

  const hooksDir = join(gitDir, 'hooks');
  try {
    mkdirSync(hooksDir, { recursive: true });

    for (const [name, body] of [
      ['pre-commit', PRE_COMMIT],
      ['pre-push', PRE_PUSH],
    ]) {
      const path = join(hooksDir, name);
      writeFileSync(path, body, { encoding: 'utf8' });
      try {
        chmodSync(path, 0o755);
      } catch {
        // chmod is a no-op on Windows; the hook still runs under Git Bash.
      }
    }

    process.stdout.write('git hooks installed (pre-commit, pre-push)\n');
  } catch (error) {
    process.stdout.write(
      `could not install git hooks: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
}

main();
