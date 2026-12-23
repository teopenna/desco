#!/usr/bin/env node
// The local dashboard over factory/jobs. It never changes job state. The one thing it writes is the factory's config
// file, from the Settings page, and only when it listens on this machine alone (see configWritable).
//   node factory/dashboard/server.mjs [port]   (all digits; 0 asks the system for a free port)
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DASHBOARD_SETTINGS,
  applySettings,
  computeStats,
  dashboardSummary,
  formatConfig,
  growthRules,
  jobTimeline,
  settingValue,
  settingsProblems,
  stageDurations,
  summarizeUsage,
} from '../lib/core.mts';
import {
  ROOT,
  jobDir,
  jobFiles,
  listJobs,
  loadConfig,
} from '../lib/env.mts';
import { dig, isObject, isPlain } from '../lib/core/values.mts';
import type { IncomingMessage, Server } from 'node:http';
import type { Job } from '../lib/core/types.mts';

/** A reply: the HTTP status and the JSON body. */
type Reply = [number, unknown];

const here = dirname(fileURLToPath(import.meta.url));
const CONFIG_FILE = join(ROOT, 'factory', 'factory.config.json');
const MAX_BODY = 256 * 1024;
let cfg = loadConfig();
const configuredPort = dig(cfg, 'dashboard', 'port');
const port = /^[0-9]+$/.test(process.argv[2] ?? '') ? Number(process.argv[2]) : typeof configuredPort === 'number' ? configuredPort : undefined;
// Loopback unless FACTORY_DASHBOARD_HOST says otherwise (serve.mjs in a container sets it to serve.host).
const host = process.env.FACTORY_DASHBOARD_HOST || '127.0.0.1';
const LOOPBACK = ['127.0.0.1', '::1', 'localhost'];
// Settings are saved only by a server no other machine can reach; a shared one shows them read-only.
const configWritable = LOOPBACK.includes(host);

/** The jobs listed under factory/jobs; each job.json the factory writes is an object. */
const jobsOf = (list: readonly unknown[]): Job[] => list.filter((j): j is Job => isPlain(j));

function state(): unknown {
  const jobs = jobsOf(listJobs());
  const pricing = dig(cfg, 'pricing');
  return {
    concurrency: dig(cfg, 'concurrency'),
    stats: computeStats(jobs, pricing, growthRules(dig(cfg, 'growth'))),
    summary: dashboardSummary(jobs, cfg),
    jobs: jobs.map((j) => ({ ...j, files: jobFiles(String(j.id)), durations: stageDurations(j), usage: summarizeUsage(j.usage, pricing).total })),
  };
}

/** The config file as the Settings page reads it. `version` is the hash of its text, sent back with a save. */
function configState(): { path: string; text: string; version: string; writable: boolean; error: string | null; problems: string[]; settings: unknown[] } {
  const text = existsSync(CONFIG_FILE) ? readFileSync(CONFIG_FILE, 'utf8') : '{}\n';
  let own: unknown = null;
  let error: string | null = null;
  try { own = JSON.parse(text); } catch (e) { error = `The config file is not valid JSON: ${String(dig(e, 'message')).slice(0, 200)}`; }
  return {
    path: 'factory/factory.config.json',
    text,
    version: createHash('sha256').update(text).digest('hex'),
    writable: configWritable,
    error,
    problems: own === null ? [] : settingsProblems(own),
    settings: DASHBOARD_SETTINGS.map((s) => ({ ...s, value: settingValue(own ?? {}, s.path), own: own !== null && s.path.split('.').reduce<unknown>((o, k) => (isObject(o) && Object.hasOwn(o, k) ? o[k] : undefined), own) !== undefined })),
  };
}

/**
 * Why this request may not change the config, or null. A page on another site can make a browser send requests to
 * 127.0.0.1: the Host check stops DNS rebinding, the Origin check stops cross-site posts, and requiring a JSON body
 * means a plain form cannot send one without a preflight this server never answers.
 */
function refuseWrite(req: IncomingMessage): string | null {
  if (!configWritable) return 'Settings are read-only on a dashboard other machines can reach. Edit factory/factory.config.json instead.';
  const hostHeader = String(req.headers.host ?? '');
  const name = hostHeader.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (!LOOPBACK.includes(name)) return 'Refused: the request did not come to this machine\'s own address.';
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${hostHeader}`) return 'Refused: the request came from another site.';
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return 'Refused: the request must send JSON.';
  return null;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => {
      size += d.length;
      if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); } else parts.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}

/** Saves `{ version, changes }` (form fields) or `{ version, raw }` (the whole file as JSON text). */
async function saveConfig(req: IncomingMessage): Promise<Reply> {
  const refused = refuseWrite(req);
  if (refused) return [403, { problems: [refused] }];
  let body: unknown;
  try { body = JSON.parse(await readBody(req)); } catch { return [400, { problems: ['The request was not readable JSON of at most 256 KB.'] }]; }
  const current = configState();
  if (dig(body, 'version') !== current.version) return [409, { problems: ['The config file changed since this page read it. Reload the page and make the change again.'] }];
  let next: unknown;
  const raw = dig(body, 'raw');
  if (typeof raw === 'string') {
    try { next = JSON.parse(raw); } catch (e) { return [422, { problems: [`Not valid JSON: ${String(dig(e, 'message')).slice(0, 200)}`] }]; }
  } else {
    if (current.error) return [422, { problems: [current.error] }];
    const applied = applySettings(JSON.parse(current.text), dig(body, 'changes'));
    if (applied.problems.length) return [422, { problems: applied.problems }];
    next = applied.cfg;
  }
  const problems = settingsProblems(next);
  if (problems.length) return [422, { problems }];
  // A temporary file renamed into place, so a reader never sees half a file.
  const tmp = `${CONFIG_FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, formatConfig(next));
  renameSync(tmp, CONFIG_FILE);
  cfg = loadConfig();
  return [200, configState()];
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '', 'http://localhost');
  const send = (code: number, type: string, body: string | Buffer): void => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(body); };
  const json = (code: number, body: unknown): void => send(code, 'application/json', JSON.stringify(body));
  try {
    if (url.pathname === '/api/config' && req.method === 'POST') return json(...(await saveConfig(req)));
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'Method not allowed');
    if (url.pathname === '/') return send(200, 'text/html; charset=utf-8', readFileSync(join(here, 'index.html')));
    if (url.pathname === '/api/state') return send(200, 'application/json', JSON.stringify(state()));
    if (url.pathname === '/api/config') return json(200, configState());
    if (url.pathname === '/api/file') {
      const id = url.searchParams.get('job');
      const name = url.searchParams.get('name');
      // Only files that the listing itself reports: no path can escape the job directory.
      if (id === null || name === null || !listJobs().some((j) => dig(j, 'id') === id) || !jobFiles(id).includes(name)) return send(404, 'text/plain', 'Not found');
      const file = join(jobDir(id), name);
      return send(existsSync(file) ? 200 : 404, 'text/plain; charset=utf-8', existsSync(file) ? readFileSync(file) : 'Not found');
    }
    if (url.pathname === '/api/timeline') {
      // One job at a time, and only one the listing itself reports.
      const id = url.searchParams.get('job');
      const job = id === null ? undefined : listJobs().find((j) => dig(j, 'id') === id);
      if (id === null || !job) return send(404, 'text/plain', 'Not found');
      return send(200, 'application/json', JSON.stringify(jobTimeline(job, jobFiles(id), dig(cfg, 'pricing'))));
    }
    send(404, 'text/plain', 'Not found');
  } catch (e) {
    send(500, 'text/plain', String(dig(e, 'message')));
  }
});

/** The port a listening server is bound to. */
const portOf = (listening: Server): unknown => { const a = listening.address(); return a !== null && typeof a === 'object' ? a.port : undefined; };
server.listen(port, host, () => console.log(`Factory dashboard: http://${host}:${portOf(server)}`));
