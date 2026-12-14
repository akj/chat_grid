import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'vite';
import { z } from 'zod';
import config from '../vite.config.ts';
import { loopbackPort, startGrid } from './live.ts';
import type { scenarios } from './scenarios.ts';

const root = resolve(import.meta.dirname, '..');
function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

const review = z.strictObject({
  scenario: z.string(),
  verdict: z.enum(['Pass', 'Fail', 'Unsure']),
  notes: z.string().max(4000).default(''),
  measurement: z.strictObject({ passed: z.boolean(), detail: z.string().max(1000) }).optional(),
});

const result = z.object({
  ...review.shape,
  at: z.string(),
  title: z.string(),
  run: z.object({
    id: z.string(), branch: z.string(), commit: z.string(), dirty: z.boolean(), requested: z.array(z.string()),
  }),
});

export type Result = z.infer<typeof result>;
export type Run = Result['run'];

function readLog(file: string) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

function history(file: string) {
  const rows: Result[] = [];
  for (const [index, line] of readLog(file).split('\n').entries()) {
    if (!line.trim()) continue;
    try {
      rows.push(result.parse(JSON.parse(line)));
    } catch {
      console.warn(`Skipping unreadable listening result on line ${index + 1} of ${file}`);
    }
  }
  return rows.reverse();
}

async function readReview(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 64 * 1024) return;
    chunks.push(chunk);
  }
  try {
    return review.safeParse(JSON.parse(Buffer.concat(chunks).toString())).data;
  } catch {
    return;
  }
}

function fail(res: ServerResponse, status: number, message: string) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(message);
}

export async function startLab(requested: string[], resultsFile = join(
  git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'listening', 'results.jsonl',
)) {
  const run: Run = {
    id: randomUUID(), branch: git('branch', '--show-current') || '(detached)',
    commit: git('rev-parse', 'HEAD'), dirty: !!git('status', '--porcelain'), requested,
  };
  const host = '127.0.0.1';
  const port = await loopbackPort();
  const address = `${host}:${port}`;
  const origin = 'http://' + address;
  let gridPort = await loopbackPort();
  while (gridPort === port) gridPort = await loopbackPort();
  let grid: Awaited<ReturnType<typeof startGrid>> | undefined;
  let starting: ReturnType<typeof startGrid> | undefined;
  let tests: typeof scenarios;

  async function closeGrid() {
    const child = starting ? await starting.catch(() => undefined) : grid;
    await child?.close();
  }

  async function results(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.url !== '/__listening/' + run.id) return fail(res, 404, 'Open the current run link.');
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET') return res.end(JSON.stringify({ run, results: history(resultsFile) }));
    if (req.method !== 'POST') return fail(res, 405, 'Expected GET or POST.');
    if (req.headers.origin !== origin) return fail(res, 403, 'Open the local run link.');
    const input = await readReview(req);
    const test = tests.find(item => item.id === input?.scenario);
    if (!test || !input || (input.measurement && !test.render)) return fail(res, 400, 'Invalid result.');
    const row: Result = { at: new Date().toISOString(), run, title: test.title, ...input };
    mkdirSync(dirname(resultsFile), { recursive: true, mode: 0o700 });
    const record = JSON.stringify(row);
    // Keep the next review on its own line even after an interrupted write.
    const last = readLog(resultsFile).at(-1);
    const separator = last && last !== '\n' ? '\n' : '';
    appendFileSync(resultsFile, separator + record + '\n', { mode: 0o600 });
    res.end(record);
  }

  const vite = await createServer({
    root, configFile: false, define: config.define, logLevel: 'error',
    server: {
      host, port, strictPort: true, cors: false, hmr: false,
      headers: { 'Permissions-Policy': 'microphone=()', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' },
      proxy: {
        '^/(ws|auth/session/(branding|sounds|set|clear))([/?]|$)': {
          target: 'http://' + host + ':' + gridPort,
          ws: true,
          // Loopback cookies are shared across ports, even with unrelated local grids.
          configure(proxy) {
            proxy.on('proxyRes', response => { delete response.headers['set-cookie']; });
          },
          bypass(req) {
            delete req.headers.cookie;
            if (!grid?.running || req.headers.host !== address) return false;
          },
        },
      },
    },
    plugins: [{
      name: 'listening-lab',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.headers.host !== address) return fail(res, 403, 'Use the local run link.');
          if (!req.url?.startsWith('/__listening/')) return next();
          results(req, res).catch(error => {
            console.error(error);
            fail(res, 500, 'Cannot access the results file. Check the runner terminal.');
          });
        });
      },
      async transformIndexHtml(_html, ctx) {
        if (ctx.originalUrl !== '/?listen=' + run.id) return;
        if (!grid?.running) {
          starting ??= startGrid(origin, gridPort);
          try {
            grid = await starting;
          } catch (error) {
            console.error(error);
            return `<!doctype html><html lang="en"><title>Temporary grid unavailable</title>
              <main><h1>Temporary grid unavailable</h1>
              <p role="alert">Check that uv is installed and run <code>uv sync --locked --no-dev</code>
              in the server directory. If the port is busy, restart the Lab. See the terminal for details.
              Close this tab and open the grid again.</p></main></html>`;
          } finally {
            starting = undefined;
          }
        }
        return [{ tag: 'script', children: grid.loginScript, injectTo: 'body' }];
      },
      closeBundle: closeGrid,
    }],
  });
  try {
    ({ scenarios: tests } = await vite.ssrLoadModule('/listening/scenarios.ts') as typeof import('./scenarios.ts'));
    const ids = new Set<string>();
    for (const test of tests) {
      if (!test) throw new Error('Each local listening test needs a default export.');
      if (typeof test.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(test.id) || ids.has(test.id) ||
          typeof test.title !== 'string' || !test.title.trim() ||
          typeof test.instructions !== 'string' || !test.instructions.trim() ||
          (test.id !== 'clock' && typeof test.render !== 'function')) {
        throw new Error('Invalid or duplicate listening test: ' + test.id);
      }
      ids.add(test.id);
    }
    for (const id of requested) {
      if (!ids.has(id)) throw new Error(`Unknown test "${id}". Choose from ${[...ids].join(', ')}.`);
    }
    await vite.listen();
    return {
      url: origin + '/listening/?run=' + run.id,
      resultsFile,
      async close() {
        // Keep the proxy alive until the grid finishes the WebSocket close handshake.
        await closeGrid();
        await vite.close();
      },
    };
  } catch (error) {
    await vite.close();
    throw error;
  }
}
