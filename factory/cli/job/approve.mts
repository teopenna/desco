// Part of the job program (factory/cli/job.mts): the approve, merge and approve-human commands (#582). What each
// decides is a set of pure functions in factory/lib/core/commands/approve.mts (#588), and the merge they end in is
// tryMerge (host-merge.mts); a command here loads the job, gathers the facts each phase needs, and applies each
// decision in the order it gives.
import {
  HOST_POLL_MS,
  decideApproveFile,
  decideApproveHuman,
  decideApproveRecord,
  decideApproveStart,
  decideMergeLock,
  decideMergeResume,
  decideMergeStart,
  decideMergeWatch,
  mergeLockHeld,
} from '../../lib/core.mts';
import {
  alive,
  jobDir,
} from '../../lib/env.mts';
import {
  createJobFile,
  jobFileExists,
  jobFilePath,
  removeJobFile,
} from '../../lib/job-files.mts';
import { dig } from '../../lib/core/values.mts';
import { SELF, cfg, codeHost, fail, say } from './session.mts';
import { loadJob, readJobText } from './jobs.mts';
import { touchedPaths } from './git.mts';
import { comment } from './host-text.mts';
import { nextHint } from './next.mts';
import { blockJob, stageRefusal, transition } from './transition.mts';
import { acceptRecommendations } from './spec-rounds.mts';
import { report } from './briefs.mts';
import { toBuild } from './spec.mts';
import { budgetSize, hostFacts, tryMerge, waitFacts } from './host-merge.mts';
import type { Args } from './args.mts';
import type { JobRecord } from './jobs.mts';

export const approveCommand: (args: Args) => void = ({ _, flags }) => {
  const job = loadJob(_[0]);
  const start = decideApproveStart(job, { stageRefusal: stageRefusal(job, 'approve'), decision: flags.decision, self: SELF });
  if (start.kind === 'refuse') fail(start.message);
  // A missing file is not read: the decision refuses it.
  const text = jobFileExists(job.id, start.file) ? readJobText(jobFilePath(job.id, start.file)) : null;
  const file = decideApproveFile({ text, dir: jobDir(job.id) });
  if (file.kind === 'refuse') fail(file.message);
  const files = touchedPaths(job);
  const decision = decideApproveRecord(job, { recommendation: start.recommendation, reason: flags.reason, files, size: budgetSize(job), cfg, now: Date.now() });
  job.approval = { ...decision.approval, escalations: [...decision.approval.escalations] };
  const then = decision.then;
  if (then.kind === 'merge') return tryMerge(job, then.by);
  blockJob(job, then.reason, then.waitingFor);
  report(job, then.message);
};

const MERGE_LOCK = 'merge.lock';

/**
 * Takes the job's merge.lock, so two `merge` runs never wait for one job at once: { held: false } when this run now
 * holds it, { held: true, text } with the lock's text when a live run does. A lock that is unreadable, old, or names a
 * dead process (or this run's own pid, which the operating system may have reused) is stale and is replaced.
 */
function takeMergeLock(job: JobRecord): { held: false } | { held: true; text: string } {
  const create = (): boolean => createJobFile(job.id, MERGE_LOCK, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  const read = (): string => readJobText(jobFilePath(job.id, MERGE_LOCK));
  if (create()) return { held: false };
  const text = read();
  if (mergeLockHeld(text, Date.now(), alive)) return { held: true, text };
  try { removeJobFile(job.id, MERGE_LOCK); } catch (e) { if (dig(e, 'code') !== 'ENOENT') throw e; }
  return create() ? { held: false } : { held: true, text: read() };
}

/** Removes the job's merge.lock only while it still names this run; never throws. */
function dropMergeLock(job: JobRecord): void {
  try { if (dig(JSON.parse(readJobText(jobFilePath(job.id, MERGE_LOCK))), 'pid') === process.pid) removeJobFile(job.id, MERGE_LOCK); } catch { /* another run's lock, or none: leave it */ }
}

const sleep = (ms: number): void => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/**
 * An approved merge waits for the host's checks: watch them for one slice (at most HOST_WATCH_SLICE_MS, never past the
 * wait's deadline), then reload the job and merge through tryMerge, which reads the host again. Writes nothing while it
 * waits, and nothing at all when the job changed meanwhile.
 */
export const mergeCommand: (args: Args) => void = ({ _ }) => {
  const job = loadJob(_[0]);
  const start = decideMergeStart(job, { stageRefusal: stageRefusal(job, 'approve'), codeHostEnabled: codeHost.enabled });
  if (start.kind === 'refuse') fail(start.message);
  if (start.kind === 'refuse-hinted') fail(`${start.lead}${nextHint(job)}`);
  const lock = takeMergeLock(job);
  const watch = decideMergeLock(job, { heldText: lock.held ? lock.text : null, self: SELF, cfg, now: Date.now() });
  if (watch.kind === 'say') return say(watch.message);
  try {
    const end = Date.now() + watch.sliceMs;
    while (Date.now() < end) {
      const t0 = Date.now();
      // Only passes time: what decides is a fresh read of the host, never how the code host's check watch ended.
      codeHost.watchChecks(job.pr?.number, { intervalSeconds: HOST_POLL_MS / 1000, timeoutMs: Math.max(1, end - t0) });
      const view = hostFacts(job);
      const wait = waitFacts(job);
      const step = decideMergeWatch(job, { view, wait, cfg, spentMs: Date.now() - t0, leftMs: end - Date.now() });
      if (step.kind === 'stop') break;
      sleep(step.sleepMs);
    }
    const fresh = loadJob(job.id);
    const resume = decideMergeResume(fresh, { since: watch.since, by: watch.by, codeHostEnabled: codeHost.enabled });
    if (resume.kind === 'merge') return tryMerge(fresh, resume.by);
    return say(`${resume.lead}${nextHint(fresh)}`);
  } finally {
    dropMergeLock(job);
  }
};

export const approveHumanCommand: (args: Args) => void = ({ _ }) => {
  const job = loadJob(_[0]);
  const decision = decideApproveHuman(job, { stageRefusal: stageRefusal(job, 'needs-human'), self: SELF, cfg, now: Date.now() });
  if (decision.kind === 'refuse') fail(decision.message);
  if (decision.kind === 'merge') return tryMerge(job, decision.by);
  if (decision.kind === 'answers') {
    acceptRecommendations(job, decision.by);
    return report(job, decision.message);
  }
  Object.assign(job, decision.changes);
  if (decision.kind === 'plan') toBuild(job, decision.note);
  else transition(job, decision.to, decision.note);
  comment(job, decision.comment);
  report(job, decision.message);
};
