// Part of the job program (factory/cli/job.mts): shared job state on origin (E6.2) (#582).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  SHARE_REF,
  WORK_REF,
  blankRoots,
  isJobId,
  scanSecrets,
  shareDecision,
} from '../../lib/core.mts';
import {
  gitTry,
  jobDir,
  savedJobIds,
} from '../../lib/env.mts';
import { dig, isPlain } from '../../lib/core/values.mts';
import { cfg, fail, isTerminal, say } from './session.mts';
import { asJob, isJobRecord } from './jobs.mts';
import { gitIn, hasOrigin } from './git.mts';
import { localRoots } from './host-text.mts';
import { instanceName } from './claims.mts';
import type { JobRecord } from './jobs.mts';

/** One shared job record as sharedRecords reads it: job and shared are null when unreadable. */
export interface SharedRecord {
  id: string;
  ref: string;
  job: JobRecord | null;
  shared: { instance?: unknown } | null;
}

/**
 * With team.share on, publishes each job this command saved to origin (E6.2): the job folder as one commit under
 * refs/factory/jobs/<id>, each file with the local roots blanked and none the secrets scan flags (shareDecision), and
 * the job's branch under refs/factory/work/<id> while it exists, so another instance can list the job and adopt it.
 * Never fails the command: a share that cannot be pushed is said and tried again at the job's next save.
 */
export function shareSaved(): void {
  if (!dig(cfg, 'team', 'share') || !hasOrigin()) return;
  const saved = [...savedJobIds].filter((id) => isJobId(id) && existsSync(join(jobDir(id), 'job.json')));
  if (!saved.length) return;
  const instance = instanceName();
  const push: string[] = [];
  for (const id of saved) {
    const job = asJob(JSON.parse(readFileSync(join(jobDir(id), 'job.json'), 'utf8')));
    const roots = localRoots(job.worktree);
    const entries: string[] = [];
    for (const name of readdirSync(jobDir(id)).sort()) {
      if (!statSync(join(jobDir(id), name)).isFile()) continue;
      const raw = readFileSync(join(jobDir(id), name), 'utf8');
      // In JSON a path's backslashes are escaped, so its values are blanked one by one rather than its text.
      const text = name.endsWith('.json') ? blankJson(raw, roots) : blankRoots(raw, roots);
      if (!shareDecision(name, text, scanSecrets).share) continue;
      entries.push(`100644 blob ${gitIn(['hash-object', '-w', '--stdin'], text)}\t${name}`);
    }
    const sharedBy = JSON.stringify({ instance, at: new Date().toISOString() }, null, 2);
    entries.push(`100644 blob ${gitIn(['hash-object', '-w', '--stdin'], `${sharedBy}\n`)}\tshared.json`);
    const tree = gitIn(['mktree'], `${entries.sort((a, b) => String(a.split('\t')[1]).localeCompare(String(b.split('\t')[1]))).join('\n')}\n`);
    const commit = gitIn(['commit-tree', tree, '-m', `Factory job ${id} at ${job.stage}, shared by ${instance}`], '');
    gitTry(['update-ref', `${SHARE_REF}${id}`, commit]);
    push.push(`+${SHARE_REF}${id}:${SHARE_REF}${id}`);
    if (gitTry(['rev-parse', '--verify', '--quiet', `refs/heads/${job.branch}`]).ok) push.push(`+refs/heads/${job.branch}:${WORK_REF}${id}`);
    // A finished job's work ref goes: its branch is merged or dropped. A ref already gone is fine.
    else if (isTerminal(job.stage)) gitTry(['push', '-q', 'origin', `:${WORK_REF}${id}`]);
  }
  const pushed = gitTry(['push', '-q', 'origin', ...push]);
  if (!pushed.ok) say(`Could not share ${saved.join(', ')} with the team: ${pushed.err.split('\n')[0]}. The next save tries again.`);
}

/** JSON text with every string value's local roots blanked; text that is not JSON is blanked as text. */
function blankJson(raw: string, roots: readonly unknown[]): string {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return blankRoots(raw, roots); }
  const walk = (v: unknown): unknown => (typeof v === 'string' ? blankRoots(v, roots) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
  return `${JSON.stringify(walk(value), null, 2)}\n`;
}

/** Fetches every shared job record; returns `{ id, job, shared, ref }` for each, job and shared null when unreadable. */
export function sharedRecords(): SharedRecord[] {
  const fetched = gitTry(['fetch', '-q', '--prune', 'origin', `+${SHARE_REF}*:${SHARE_REF}*`]);
  if (!fetched.ok) fail(`Could not fetch the team's jobs from origin: ${fetched.err.split('\n')[0]}`);
  const refs = gitTry(['for-each-ref', '--format=%(refname)', SHARE_REF]).out.split('\n').filter(Boolean);
  const read = (spec: string): unknown => { const r = gitTry(['show', spec]); try { return r.ok ? JSON.parse(r.out) : null; } catch { return null; } };
  const readJob = (spec: string): JobRecord | null => { const job = read(spec); return isJobRecord(job) ? job : null; };
  const readShared = (spec: string): { instance?: unknown } | null => { const shared = read(spec); return isPlain(shared) ? shared : null; };
  return refs.map((ref) => ref.slice(SHARE_REF.length)).filter(isJobId)
    .map((id) => ({ id, ref: `${SHARE_REF}${id}`, job: readJob(`${SHARE_REF}${id}:job.json`), shared: readShared(`${SHARE_REF}${id}:shared.json`) }));
}
