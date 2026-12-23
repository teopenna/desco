#!/usr/bin/env node
// A factory worker (E6.5): `node factory/bin/worker.mjs [--once]` asks the coordinator (coordinator.url, or
// FACTORY_COORDINATOR_URL) for a ticket, runs its job with the headless orchestrator, and reports how it ended. While
// the job runs it sends heartbeats; if the coordinator says the lease is gone, it stops the run, since another worker
// now owns the ticket. A lease that names a job resumes it: from this checkout, or adopted from the shared refs
// (team.share), so a job whose worker died goes on here. With nothing queued it asks again every minute; --once asks
// once and exits. Needs FACTORY_INSTANCE (this worker's name) and FACTORY_COORDINATOR_TOKEN (its own token when the
// coordinator lists its workers). Its name goes on every job history entry and git commit its runs make (E6.6), and the
// stages and models the lease permits go to the run, which stops a job at a step this worker may not take.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isInstanceName,
} from '../lib/core.mts';
import {
  JOBS_DIR,
  ROOT,
  loadConfig,
} from '../lib/env.mts';
import { dig, stringList } from '../lib/core/values.mts';

/** The coordinator's answer: its HTTP status (0 when it could not be reached) and its JSON body. */
interface Answer {
  status: number;
  body: unknown;
}

const once = process.argv.slice(2).includes('--once');
if (process.argv.slice(2).some((a) => a !== '--once')) {
  console.error('Usage: node factory/bin/worker.mjs [--once]');
  process.exit(2);
}
const cfg = loadConfig();
const configured = dig(cfg, 'coordinator', 'url');
const url = (process.env.FACTORY_COORDINATOR_URL || (typeof configured === 'string' ? configured : '')).replace(/\/$/, '');
const worker = process.env.FACTORY_INSTANCE;
const token = process.env.FACTORY_COORDINATOR_TOKEN;
const problems = [];
if (!/^https?:\/\/\S+$/.test(url)) problems.push('Set coordinator.url in factory/factory.config.json, or FACTORY_COORDINATOR_URL.');
if (!isInstanceName(worker)) problems.push('Set FACTORY_INSTANCE to this worker\'s name: 1 to 64 letters, digits, ".", "_" or "-".');
if (!token) problems.push('Set FACTORY_COORDINATOR_TOKEN to the coordinator\'s token.');
if (problems.length) {
  for (const p of problems) console.error(`ERROR: ${p}`);
  process.exit(1);
}
const JOB = fileURLToPath(new URL('../bin/job.mjs', import.meta.url));
// Tests name a stand-in for the headless orchestrator, which would otherwise start real agents.
const RUN = process.env.FACTORY_WORKER_RUN || fileURLToPath(new URL('../bin/run.mjs', import.meta.url));
const POLL_MS = 60_000;
const log = (line: string): void => console.log(`${new Date().toISOString()} ${line}`);
// Job commands run under the lease: tracker claims are the coordinator's job now (FACTORY_LEASE).
const env = { ...process.env, FACTORY_ROOT: ROOT, FACTORY_LEASE: '1', FACTORY_WORKER: worker, GIT_AUTHOR_NAME: `factory (${worker})`, GIT_COMMITTER_NAME: `factory (${worker})` };

/** One call to the coordinator; returns `{ status, body }`, or `{ status: 0, body: { error } }` when it cannot be reached. */
async function call(path: string, body: Record<string, unknown>): Promise<Answer> {
  try {
    const res = await fetch(`${url}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Factory-Worker': String(worker) }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    return { status: res.status, body: await res.json().catch((): unknown => ({})) };
  } catch (e) {
    return { status: 0, body: { error: dig(e, 'message') } };
  }
}

const job = (...argv: string[]) => spawnSync(process.execPath, [JOB, ...argv], { cwd: ROOT, env, encoding: 'utf8' });
const stageOf = (id: string): unknown => { try { return dig(JSON.parse(readFileSync(join(JOBS_DIR, id, 'job.json'), 'utf8')), 'stage'); } catch { return null; } };

/** The job for a lease, here: the one it names (adopted when this checkout lacks it), or a new one for its ticket. */
function jobFor(lease: unknown): { id: string } | { error: string } {
  const named = dig(lease, 'jobId');
  const jobId = typeof named === 'string' ? named : null;
  if (jobId && existsSync(join(JOBS_DIR, jobId, 'job.json'))) return { id: jobId };
  const r = jobId ? job('adopt', jobId, '--force') : job('create', String(dig(lease, 'ticket')));
  const id = jobId ?? /^Created job (\S+) on branch /m.exec(r.stdout)?.[1];
  if (r.status !== 0 || !id) return { error: `${(r.stdout + r.stderr).trim().split('\n').pop()}` };
  return { id };
}

/** Works one lease to its end. Returns false when the lease was lost, so the run was stopped. */
async function work(lease: unknown): Promise<boolean> {
  const [name, jobId] = [dig(lease, 'lease'), dig(lease, 'jobId')];
  log(`Leased ticket ${dig(lease, 'ticket')} (${name})${jobId ? `, resuming ${jobId}` : ''}.`);
  const got = jobFor(lease);
  if ('error' in got) {
    log(`Could not set up the job: ${got.error}`);
    await call('/release', { lease: name, stage: 'setup-failed', jobId });
    return true;
  }
  let lost = false;
  // The coordinator sends each permission as a list of names (workerAuth).
  const [stages, models] = [dig(lease, 'permissions', 'stages'), dig(lease, 'permissions', 'models')];
  const runEnv = { ...env, ...(stages ? { FACTORY_ALLOWED_STAGES: stringList(stages).join(',') } : {}), ...(models ? { FACTORY_ALLOWED_MODELS: stringList(models).join(',') } : {}) };
  const child = spawn(process.execPath, [RUN, got.id], { cwd: ROOT, env: runEnv, stdio: ['ignore', 'inherit', 'inherit'] });
  const beat = async () => {
    const r = await call('/heartbeat', { lease: name, jobId: got.id });
    if (r.status === 409 && !lost) {
      lost = true;
      log(`The coordinator took the lease back (${dig(r.body, 'error')}). Stopping the run.`);
      child.kill('SIGINT');
    }
  };
  await beat();
  const every = Math.max(5_000, Math.floor((Number(dig(lease, 'until')) - Date.now()) / 3));
  const timer = setInterval(beat, every);
  const code = await new Promise<number | null>((done) => child.on('exit', (exit) => done(exit)));
  clearInterval(timer);
  if (lost) return false;
  const stage = stageOf(got.id);
  const r = await call('/release', { lease: name, stage, jobId: got.id });
  log(`Run ended (exit ${code}) with ${got.id} at ${stage}: the coordinator marks the ticket ${dig(r.body, 'to') ?? `unchanged (${dig(r.body, 'error')})`}.`);
  return true;
}

let stopping = false;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });
for (;;) {
  const r = await call('/lease', {});
  if (r.status !== 200) log(`The coordinator did not answer the lease: ${dig(r.body, 'error') ?? r.status}.`);
  else if (dig(r.body, 'lease')) await work(r.body);
  else if (once) log('Nothing is queued.');
  if (once || stopping) break;
  if (!(r.status === 200 && dig(r.body, 'lease'))) await new Promise((done) => setTimeout(done, POLL_MS));
}
