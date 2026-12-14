import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const client = resolve(import.meta.dirname, '..');

/** Ask the OS for a free port, or check a previously selected one before lazy startup. */
export async function loopbackPort(port = 0) {
  const probe = createServer().listen(port, host);
  await once(probe, 'listening');
  const address = probe.address() as AddressInfo;
  await probe[Symbol.asyncDispose]();
  return address.port;
}

/** Each listening run owns its account, world and child process. */
export async function startGrid(origin: string, requestedPort: number) {
  const port = await loopbackPort(requestedPort);
  const target = `http://${host}:${port}`;
  const password = randomBytes(16).toString('hex');
  const child = spawn('uv', ['run', '--project', '../server', '--no-sync', 'python', 'e2e/grid.py', '--clock'], {
    cwd: client,
    stdio: ['pipe', 'inherit', 'inherit'],
    env: {
      ...process.env,
      PYTHONPATH: resolve(client, '../server'),
      CHGRID_E2E_ORIGIN: origin,
      CHGRID_E2E_PORT: String(port),
      CHGRID_E2E_PASSWORD: password,
    },
  });
  let failure: Error | undefined;
  child.once('error', error => { failure = error; });
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  const grid = {
    target,
    get running() {
      return !child.stdin.writableEnded && !failure && child.exitCode === null && child.signalCode === null;
    },
    close() {
      // Closing stdin reaches the grid even when uv runs it as a subprocess.
      child.stdin.end();
      return closed;
    },
    // Injected only into the lab's launch page. Use the app's normal credentials flow.
    loginScript: `window.addEventListener('load', () => {
      document.querySelector('#authUsername').value = 'tester';
      const password = document.querySelector('#authPassword');
      password.value = '${password}';
      password.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#connectButton').click();
    });`,
  };

  const timeout = AbortSignal.timeout(15_000);
  try {
    while (grid.running && !timeout.aborted) {
      const response = await fetch(`${target}/auth/session/branding`, { signal: timeout }).catch(() => null);
      if (response) {
        if (response.ok && (await response.json()).gridName === 'Listening Lab') return grid;
        break;
      }
      await delay(100);
    }
    throw failure ?? new Error('Temporary grid did not start. Run uv sync in server/ and try again.');
  } catch (error) {
    // A stalled bootstrap may never reach the grid's stdin reader.
    if (timeout.aborted) child.kill();
    await grid.close();
    throw error;
  }
}
