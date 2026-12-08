// `npm run dev`: the API on an embedded database (port 3001) and the web app
// (port 3000), together, with each line of output labelled by where it came
// from. Stopping either stops both: a web app talking to a dead API is a
// screen of errors that looks like a bug.

import { spawn } from 'node:child_process';

const isWindows = process.platform === 'win32';
const children = [];
let stopping = false;

function start(label, colour, workspace) {
  const child = spawn('npm', ['run', 'dev', '--workspace', workspace], {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWindows,
    env: { ...process.env, FORCE_COLOR: '1' },
  });
  const tag = `\u001b[${colour}m[${label}]\u001b[0m `;
  const relay = (stream, out) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) out.write(tag + line + '\n');
    });
  };
  relay(child.stdout, process.stdout);
  relay(child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (!stopping) {
      process.stderr.write(`${tag}exited with code ${String(code)}; stopping the other\n`);
      stopAll(code ?? 1);
    }
  });
  children.push(child);
}

function stopAll(code) {
  stopping = true;
  for (const child of children) {
    if (child.exitCode !== null) continue;
    if (isWindows) {
      // npm on Windows spawns through cmd; kill the whole tree.
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  }
  setTimeout(() => process.exit(code), 500);
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));

start('api', '36', '@haemos/api');
start('web', '35', '@haemos/web');
