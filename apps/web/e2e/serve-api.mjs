// The walk-through's API: the development server on a database that exists
// only for this run.
//
// Same entry point as `npm run dev:api` — PGlite, the reference data, the
// development users and storage locations, the DEV identity stub — but its
// data lives in a temporary folder that is emptied before every run, so the
// walk-through starts from nothing and leaves nothing in apps/api/.data.

import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'api');
const data = join(tmpdir(), 'haemos-e2e');

// A previous run killed mid-way may have left its database; start empty.
rmSync(data, { recursive: true, force: true });
mkdirSync(data, { recursive: true });

const child = spawn('npx', ['tsx', 'src/dev/serve.ts'], {
  cwd: apiRoot,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    HAEMOS_DEV_DATA: data,
    HAEMOS_E2E_MEMORY: '1',
    PORT: process.env.PORT ?? '3101',
    LOG_PRETTY: 'false',
    LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn',
  },
});

child.on('exit', (code) => {
  rmSync(data, { recursive: true, force: true });
  process.exit(code ?? 0);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
