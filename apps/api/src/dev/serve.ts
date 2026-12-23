import { startServer } from '../bootstrap.js';
import { localOptions } from './local.js';
try {
  await startServer(await localOptions());
} catch (error) {
  process.stderr.write(
    `dev server failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}
