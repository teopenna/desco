#!/usr/bin/env node
// The factory as a service (E6.3): `node factory/bin/serve.mjs [--once] [--port <n>]` runs, pass after pass, what a
// person would run by hand: a fast-forward of the checkout, the collector (serve.collect), and the headless orchestrator
// over the whole queue (run.mjs). A pass starts every serve.intervalMinutes, and sooner when the tracker or code host
// calls POST /webhook with the shared secret (FACTORY_WEBHOOK_SECRET; verifyWebhook). GET /health answers how the last
// pass went. With serve.dashboardPort set, the dashboard runs beside it on that port and the same host.
// Each step is its own process, so a crash in one pass never stops the service. SIGINT or SIGTERM stops it after the
// running step has stopped: the orchestrator gets the signal and ends its job script commands first.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  MIN_PASS_GAP_MS,
  SERVE_DEFAULTS,
  nextPassDelay,
  serveConfigProblems,
  verifyWebhook,
} from '../lib/core.mts';
import {
  ROOT,
  loadConfig,
} from '../lib/env.mts';
import { dig, isPlain } from '../lib/core/values.mts';

/** The `serve` settings after the defaults, FACTORY_SERVE_HOST and --port: serveConfigProblems has checked them. */
interface ServeSettings {
  intervalMinutes: number;
  port: number;
  host: string;
  collect: boolean;
  dashboardPort?: number;
}

/** One step of the last pass and its exit code (null when it was killed, -1 when it could not start). */
interface StepEnd {
  name: string;
  code: number | null;
}

const USAGE = 'Usage: node factory/bin/serve.mjs [--once] [--port <n>]';
const BODY_MAX = 1024 * 1024;
const args = process.argv.slice(2);
const once = args.includes('--once');
const portAt = args.indexOf('--port');
const portArg = portAt === -1 ? undefined : args[portAt + 1];
if (args.some((a, i) => !(a === '--once' || a === '--port' || (i === portAt + 1 && portAt !== -1))) || (portAt !== -1 && !/^[0-9]{1,5}$/.test(portArg ?? ''))) {
  console.error(USAGE);
  process.exit(2);
}
const cfg = loadConfig();
const problems = serveConfigProblems(cfg);
if (problems.length) {
  for (const p of problems) console.error(`ERROR: ${p}`);
  process.exit(1);
}
// FACTORY_SERVE_HOST overrides serve.host: the container's entrypoint sets 0.0.0.0 so the port can be published.
const envHost = process.env.FACTORY_SERVE_HOST;
if (envHost !== undefined && serveConfigProblems({ serve: { host: envHost } }).length) {
  console.error('ERROR: FACTORY_SERVE_HOST must be a host name or address.');
  process.exit(1);
}
const own = dig(cfg, 'serve');
const set = isPlain(own) ? own : {};
const pick = <T,>(key: string, ok: (v: unknown) => v is T, fallback: T): T => { const v = set[key]; return ok(v) ? v : fallback; };
const isNumber = (v: unknown): v is number => typeof v === 'number';
const s: ServeSettings = {
  intervalMinutes: pick('intervalMinutes', isNumber, SERVE_DEFAULTS.intervalMinutes),
  port: portArg === undefined ? pick('port', isNumber, SERVE_DEFAULTS.port) : Number(portArg),
  host: envHost ?? pick('host', (v): v is string => typeof v === 'string', SERVE_DEFAULTS.host),
  collect: pick('collect', (v): v is boolean => typeof v === 'boolean', SERVE_DEFAULTS.collect),
  ...(isNumber(set.dashboardPort) ? { dashboardPort: set.dashboardPort } : {}),
};
// The launchers in factory/bin, which check the Node version before loading the program.
const bin = (name: string): string => fileURLToPath(new URL(name, new URL('../bin/', import.meta.url)));
const log = (line: string): void => console.log(`${new Date().toISOString()} ${line}`);

const state: { passes: number; running: boolean; lastStart: number | null; lastEnd: number | null; lastSteps: StepEnd[]; woken: boolean; stopping: boolean } = { passes: 0, running: false, lastStart: null, lastEnd: null, lastSteps: [], woken: false, stopping: false };
let child: ChildProcess | null = null;
let wake = (): void => {};

/** Runs one step as a child process with the service's output; resolves to its exit code (null when killed). */
function step(name: string, command: string, argv: string[]): Promise<number | null> {
  return new Promise((done) => {
    const started = spawn(command, argv, { cwd: ROOT, env: { ...process.env, FACTORY_ROOT: ROOT }, stdio: ['ignore', 'inherit', 'inherit'] });
    child = started;
    started.on('error', (e) => { log(`${name} could not start: ${e.message}`); child = null; done(-1); });
    started.on('exit', (code) => { child = null; done(code); });
  });
}

/** One pass: fast-forward the checkout, collect, then run the queue. A failed step is said and the pass goes on. */
async function pass(): Promise<void> {
  state.running = true;
  state.lastStart = Date.now();
  state.woken = false;
  state.passes += 1;
  log(`Pass ${state.passes} starts.`);
  const steps: [string, string, string[]][] = [['pull', 'git', ['pull', '--ff-only', '-q']]];
  // A fresh clone (a CI run, a new container volume) gets this instance's shared jobs back before anything runs.
  if (dig(cfg, 'team', 'share')) steps.push(['restore', process.execPath, [bin('./job.mjs'), 'restore']]);
  if (s.collect) steps.push(['collect', process.execPath, [bin('./collect.mjs')]]);
  steps.push(['run', process.execPath, [bin('./run.mjs')]]);
  state.lastSteps = [];
  for (const [name, command, argv] of steps) {
    if (state.stopping) break;
    const code = await step(name, command, argv);
    state.lastSteps.push({ name, code });
    if (code !== 0) log(`${name} exited ${code}.`);
  }
  state.running = false;
  state.lastEnd = Date.now();
  log(`Pass ${state.passes} ended.`);
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
const server = createServer((req, res) => {
  const send = (code: number, body: unknown): void => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(`${JSON.stringify(body)}\n`); };
  const path = new URL(req.url ?? '', 'http://service').pathname;
  if (req.method === 'GET' && path === '/health') {
    return send(200, { ok: true, passes: state.passes, running: state.running, lastStart: iso(state.lastStart), lastEnd: iso(state.lastEnd), lastSteps: state.lastSteps });
  }
  if (req.method !== 'POST' || path !== '/webhook') return send(404, { ok: false, error: 'not found' });
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (c: Buffer) => {
    size += c.length;
    if (size > BODY_MAX) { send(413, { ok: false, error: 'body too large' }); req.destroy(); } else chunks.push(c);
  });
  req.on('end', () => {
    if (size > BODY_MAX) return;
    const check = verifyWebhook(req.headers, Buffer.concat(chunks), process.env.FACTORY_WEBHOOK_SECRET);
    if (!check.ok) return send(401, { ok: false, error: check.reason });
    // The event itself is not read: every pass reads the whole queue, so any event only means "look now".
    state.woken = true;
    wake();
    send(202, { ok: true, from: check.from, next: state.running ? 'after the running pass' : 'now' });
  });
});

const stop = () => {
  if (state.stopping) { if (child) child.kill('SIGKILL'); return; }
  state.stopping = true;
  log('Stopping after the running step.');
  if (child) child.kill('SIGTERM');
  wake();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

let dashboard = null;
if (!once && s.dashboardPort !== undefined) {
  dashboard = spawn(process.execPath, [fileURLToPath(new URL('../dashboard/server.mjs', import.meta.url)), String(s.dashboardPort)], { cwd: ROOT, env: { ...process.env, FACTORY_ROOT: ROOT, FACTORY_DASHBOARD_HOST: s.host }, stdio: ['ignore', 'inherit', 'inherit'] });
}

// A CI run starts from a fresh clone every time: without team.share its jobs would start over each run.
if (process.env.CI && !dig(cfg, 'team', 'share')) log('Warning: this looks like a CI run and team.share is off, so jobs started in this run are lost when it ends. Turn team.share on.');
/** The port a listening server is bound to. */
const portOf = (listening: Server): unknown => { const a = listening.address(); return a !== null && typeof a === 'object' ? a.port : undefined; };
if (!once) await new Promise<void>((done) => server.listen(s.port, s.host, () => done()));
if (!once) log(`Factory service: http://${s.host}:${portOf(server)} (POST /webhook, GET /health), a pass every ${s.intervalMinutes} minutes.`);
for (;;) {
  await pass();
  if (once || state.stopping) break;
  const delay = nextPassDelay({ lastStart: state.lastStart ?? 0, now: Date.now(), intervalMinutes: s.intervalMinutes, woken: state.woken });
  await new Promise<void>((done) => {
    const t = setTimeout(done, delay);
    // A webhook during the wait brings the pass forward, never sooner than MIN_PASS_GAP_MS after the last one began.
    wake = () => {
      clearTimeout(t);
      if (state.stopping) return done();
      setTimeout(done, Math.max(0, (state.lastStart ?? 0) + MIN_PASS_GAP_MS - Date.now()));
    };
  });
  wake = () => {};
  if (state.stopping) break;
}
server.close();
if (dashboard) dashboard.kill('SIGTERM');
log('Stopped.');
