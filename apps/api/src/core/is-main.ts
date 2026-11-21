/**
 * Is this module the process entry point?
 *
 * ESM has no `require.main === module`, and the naive substitute
 * `import.meta.url.endsWith('script.ts')` is true when the module is IMPORTED
 * as well as when it is run — so a `process.exit()` guarded that way fires
 * inside the test that imports it, taking the test runner down with it.
 *
 * Comparing the resolved entry path is the correct check.
 */

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function isMainModule(importMetaUrl: string): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;

  try {
    const thisFile = realpathSync(fileURLToPath(importMetaUrl));
    const entryFile = realpathSync(resolve(entry));
    return thisFile === entryFile;
  } catch {
    // A path that cannot be resolved is not the entry point.
    return false;
  }
}
