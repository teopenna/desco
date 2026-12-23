#!/usr/bin/env node
// The shared coordinator (E6.5): `node factory/bin/coordinator.mjs [--port <n>]` owns the factory's queue for one
// repository. Every coordinator.refreshSeconds it reads the tracker's ready tickets into the queue and lapses leases
// whose worker stopped sending heartbeats. Workers (factory/bin/worker.mjs) call it over HTTP, each request carrying
// `X-Factory-Worker: <name>` and `Authorization: Bearer <token>`: the worker's own token when coordinator.workers
// lists each worker with its token's hash and its permissions (E6.6), else the shared FACTORY_COORDINATOR_TOKEN:
//   POST /lease      { worker }                       -> { lease, ticket, jobId, until } or { lease: null }
//   POST /heartbeat  { worker, lease, jobId? }        -> { until }, or 409 when the lease is gone
//   POST /release    { worker, lease, stage, jobId }  -> { to }
//   GET  /status                                     -> the queue
// The state is kept in .factory/coordinator.json, written whole after each change, so a restart loses nothing. Every
// lease, release, lapse and refused request is appended to .factory/coordinator-audit.jsonl with the worker's name.
// The decisions are in core/coordinator.mts; this file is the HTTP and the disk.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { dirname, join } from 'node:path';
import { openTracker } from '../lib/hosts.mts';
import {
  COORDINATOR_DEFAULTS,
  coordinatorConfigProblems,
  coordinatorState,
  coordinatorView,
  expireLeases,
  heartbeat,
  hostChoice,
  leaseNext,
  refreshQueue,
  releaseLease,
  ticketAllowed,
  workerAuth,
} from '../lib/core.mts';
import {
  ROOT,
  loadConfig,
} from '../lib/env.mts';
import { dig, isPlain } from '../lib/core/values.mts';

const args = process.argv.slice(2);
const portAt = args.indexOf('--port');
if ((args.length && portAt !== 0) || args.length > 2 || (portAt === 0 && !/^[0-9]{1,5}$/.test(args[1] ?? ''))) {
  console.error('Usage: node factory/bin/coordinator.mjs [--port <n>]');
  process.exit(2);
}
const cfg = loadConfig();
const problems = [...coordinatorConfigProblems(cfg), ...hostChoice(cfg).problems];
const token = process.env.FACTORY_COORDINATOR_TOKEN;
if (dig(cfg, 'coordinator', 'workers') === undefined && (typeof token !== 'string' || token.length < 16)) problems.push('Set FACTORY_COORDINATOR_TOKEN to a secret of at least 16 characters, or list each worker with its own token in coordinator.workers.');
if (problems.length) {
  for (const p of problems) console.error(`ERROR: ${p}`);
  process.exit(1);
}
// The server's settings: the defaults under the config's coordinator block (coordinatorConfigProblems has checked it).
const own = dig(cfg, 'coordinator');
const set = isPlain(own) ? own : {};
const whole = (key: 'port' | 'leaseSeconds' | 'refreshSeconds' | 'recheckMinutes'): number => { const v = set[key]; return typeof v === 'number' ? v : COORDINATOR_DEFAULTS[key]; };
const c = {
  port: portAt === 0 ? Number(args[1]) : whole('port'),
  host: typeof set.host === 'string' ? set.host : COORDINATOR_DEFAULTS.host,
  leaseSeconds: whole('leaseSeconds'),
  refreshSeconds: whole('refreshSeconds'),
  recheckMinutes: whole('recheckMinutes'),
};
const tracker = openTracker(cfg);
if (!tracker.enabled) {
  console.error('ERROR: the coordinator reads the queue from the tracker, and the tracker is off.');
  process.exit(1);
}
const FILE = join(ROOT, '.factory', 'coordinator.json');
const log = (line: string): void => console.log(`${new Date().toISOString()} ${line}`);
const AUDIT = join(ROOT, '.factory', 'coordinator-audit.jsonl');
/** Appends one action to the audit log: who did what to which ticket, when. */
const audit = (entry: Record<string, unknown>): void => {
  mkdirSync(dirname(AUDIT), { recursive: true });
  appendFileSync(AUDIT, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
};

let state = coordinatorState(existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : null);
const save = () => {
  mkdirSync(dirname(FILE), { recursive: true });
  writeFileSync(`${FILE}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${FILE}.tmp`, FILE);
};

/** Lapses the leases whose worker stopped sending heartbeats, and says which. */
function lapse(now: number): void {
  const leased = new Set(Object.values(state.tickets).filter((t) => t.state === 'leased').map((t) => String(t.id)));
  state = expireLeases(state, now, c.recheckMinutes);
  for (const t of Object.values(state.tickets)) {
    if (leased.has(String(t.id)) && t.state === 'queued') {
      log(`The lease on ${t.id} lapsed: ${t.lapsedFrom} stopped sending heartbeats. The next worker resumes it.`);
      audit({ worker: t.lapsedFrom, action: 'lapse', ticket: t.id, jobId: t.jobId });
    }
  }
}

/** Reads the tracker's ready tickets into the queue and lapses dead leases. A tracker error keeps the queue as it is. */
function refresh(): void {
  try {
    state = refreshQueue(state, tracker.readyTickets().map((t) => ({ id: t.id, labels: t.labels })), Date.now());
  } catch (e) {
    log(`Could not read the tracker: ${String(dig(e, 'message')).split('\n')[0]}`);
  }
  lapse(Date.now());
  save();
}

const server = createServer((req, res) => {
  const send = (code: number, body: unknown): void => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(`${JSON.stringify(body)}\n`); };
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= 65_536) chunks.push(chunk); });
  req.on('end', () => {
    if (size > 65_536) return send(413, { error: 'body too large' });
    const named = req.headers['x-factory-worker'];
    const worker = typeof named === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(named) ? named : null;
    if (!worker) return send(400, { error: 'X-Factory-Worker must name the worker: 1 to 64 letters, digits, ".", "_" or "-"' });
    const auth = workerAuth({ workers: dig(cfg, 'coordinator', 'workers'), shared: token }, worker, /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]);
    if (!auth.ok) {
      audit({ worker, action: 'refused', path: req.url, reason: auth.reason });
      return send(401, { error: auth.reason });
    }
    const path = new URL(req.url ?? '', 'http://coordinator').pathname;
    if (req.method === 'GET' && path === '/status') return send(200, { queue: coordinatorView(state) });
    if (req.method !== 'POST') return send(404, { error: 'not found' });
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return send(400, { error: 'the body must be JSON' }); }
    const now = Date.now();
    if (path === '/lease') {
      lapse(now);
      // A worker is offered only the tickets its permissions allow; the rest wait for a worker that may take them.
      const r = leaseNext(state, worker, now, c.leaseSeconds, (t) => ticketAllowed(auth.permissions, t));
      state = r.state;
      if (r.lease) {
        save();
        log(`${worker} leased ${r.lease.ticket} (${r.lease.lease})${r.lease.jobId ? `, to resume ${r.lease.jobId}` : ''}.`);
        audit({ worker, action: 'lease', ticket: r.lease.ticket, lease: r.lease.lease, jobId: r.lease.jobId });
      }
      return send(200, r.lease ? { ...r.lease, permissions: auth.permissions } : { lease: null });
    }
    if (path === '/heartbeat') {
      const jobId = dig(body, 'jobId');
      const r = heartbeat(state, dig(body, 'lease'), worker, now, c.leaseSeconds, typeof jobId === 'string' ? jobId : null);
      if ('error' in r) return send(409, { error: r.error });
      state = r.state;
      save();
      return send(200, { until: r.until });
    }
    if (path === '/release') {
      const [lease, stage, jobId] = [dig(body, 'lease'), dig(body, 'stage'), dig(body, 'jobId')];
      const r = releaseLease(state, lease, worker, now, { stage, jobId: typeof jobId === 'string' ? jobId : null });
      if ('error' in r) return send(409, { error: r.error });
      state = r.state;
      save();
      log(`${worker} released ${lease} at ${stage}: the ticket is ${r.to}.`);
      audit({ worker, action: 'release', lease, jobId: jobId ?? null, stage: stage ?? null, to: r.to });
      return send(200, { to: r.to });
    }
    return send(404, { error: 'not found' });
  });
});

refresh();
const timer = setInterval(refresh, c.refreshSeconds * 1000);
/** The port a listening server is bound to. */
const portOf = (listening: Server): unknown => { const a = listening.address(); return a !== null && typeof a === 'object' ? a.port : undefined; };
server.listen(c.port, c.host, () => log(`Factory coordinator: http://${c.host}:${portOf(server)}, leases of ${c.leaseSeconds} seconds.`));
const stop = () => { clearInterval(timer); server.close(); save(); log('Stopped.'); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
