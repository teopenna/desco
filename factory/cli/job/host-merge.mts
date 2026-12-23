// Part of the job program (factory/cli/job.mts): the merge of the pinned head, the base check and the waits on the host
// (#582). What each step decides is a pure function in factory/lib/core/commands/merge.mts (#588), over the host and
// base policy of factory/lib/core/host.mts; the functions here gather the facts each phase needs (git, the host) and
// apply each decision in the order it gives.
import {
  COMMIT_LOG_FORMAT,
  commitRecords,
  decideBaseContained,
  decideChecksWait,
  decideDoMerge,
  decideHeadPin,
  decideHostHold,
  decideHostMerged,
  decideLocalMerge,
  decideLocalMerged,
  decideMergeBase,
  decideMergeFailed,
  decideMergeHost,
  decideMergeHostFirst,
  decideMergeRechecked,
  decideMoveHead,
  decideMovedHead,
  decideNewSkipHold,
  decideReGate,
  decideReGateFailed,
  decideReGateForward,
  decideReGateStart,
  decideRecheckMerge,
  decideRecordMerged,
  mergeMessage,
  repoSizeFrom,
  sizeBudget,
} from '../../lib/core.mts';
import {
  git,
  gitRaw,
  gitTry,
  saveJob,
  writeJobFile,
} from '../../lib/env.mts';
import {
  jobFileExists,
  pathExists,
  readJobFile,
} from '../../lib/job-files.mts';
import { tail } from '../../lib/checks.mts';
import { attempt } from '../../lib/hosts.mts';
import { dig } from '../../lib/core/values.mts';
import { cfg, codeHost, tracker } from './session.mts';
import { worktreeOf } from './jobs.mts';
import { changedFiles, cleanupWorktree, isAncestor } from './git.mts';
import { comment, hostText, tellTicket } from './host-text.mts';
import { blockJob, transition } from './transition.mts';
import { openPr } from './records.mts';
import { report } from './briefs.mts';
import { adoptAttribution, runGate } from './gate-run.mts';
import type { RepoSize } from '../../lib/core/spend/index.mts';
import type { BaseCheckFacts, HeadPinDecision, HostPending } from '../../lib/core/host.mts';
import type { BaseMove, HostHold, MergeHostInput, MergeRechecked } from '../../lib/core/commands/index.mts';
import type { JobRecord } from './jobs.mts';
import type { GateOutcome } from './gate-run.mts';

/** The gate record a gate run made. */
type GateRecord = GateOutcome['record'];

/** The clock and the push record decideHostMerge needs; `since` is when the wait for the host's checks began. */
export const waitFacts = (job: JobRecord, since: unknown = dig(job.checksWait, 'since') ?? null) => ({ now: Date.now(), pushed: job.pr?.pushed ?? null, since });

/** The pull request as the host sees it; null with no pull request, GitHub off, or an answer that is not JSON. */
export function hostFacts(job: JobRecord): unknown {
  return job.pr && codeHost.enabled ? codeHost.pull(job.pr.number) : null;
}

/** The host facts the merge decisions read: `view`, a fresh waitFacts(job), whether the code host is on, and the config. */
const hostInput = (job: JobRecord, view: unknown): MergeHostInput => ({ view, wait: waitFacts(job), codeHostEnabled: codeHost.enabled, cfg });

/** The remote branch's head, fetched into its tracking ref only (never the job's branch); '' when it cannot be read. */
export function remoteHead(job: JobRecord): string {
  const ref = `refs/remotes/origin/${job.branch}`;
  const r = gitTry(['fetch', 'origin', `+refs/heads/${job.branch}:${ref}`]).ok ? gitTry(['rev-parse', '--verify', `${ref}^{commit}`]) : { ok: false, out: '' };
  return r.ok ? r.out : '';
}

/** decideHeadPin with the remote branch's real head, read when the host shows a commit other than the pinned one. */
export function pinRemote(job: JobRecord, remote: string = remoteHead(job)): HeadPinDecision {
  const pinned = job.lastGate?.head ?? null;
  const l = gitTry(['rev-parse', '--verify', `${job.branch}^{commit}`]);
  const moved = remote && remote !== pinned ? remote : l.ok ? l.out : '';
  return decideHeadPin({ pinned, local: l.ok ? l.out : '', remote, keepsPinned: pinned && moved ? isAncestor(pinned, moved) : null }, job, cfg);
}

/** In a merge: the host showed another head, so pin the fetched remote head and, when it really moved, act on it (a headline); null when it did not. */
function hostMoved(job: JobRecord): string | null {
  const d = decideMovedHead(pinRemote(job));
  return d.kind === 'move-head' ? moveHead(job, d.decision, true) : null;
}

/** git checks out `sha` in the worktree `wt` by a fast-forward: null when it did (or the worktree is already there, so no merge is run), else git's error. */
function fastForward(wt: string, sha: string): string | null {
  if (git(['rev-parse', 'HEAD'], wt) === sha) return null;
  const ff = gitTry(['merge', '--ff-only', sha], wt);
  return ff.ok ? null : ff.err;
}

/** The branch moved after review and descends from the reviewed head: fast-forward the worktree to it and gate it as a new round, with the last build note carried forward. Throws before changing anything when that cannot be done. */
function reGate(job: JobRecord, d: Extract<HeadPinDecision, { next: 'gate' }>): string {
  const wt = worktreeOf(job);
  const start = decideReGateStart({ dirty: git(['status', '--porcelain'], wt) });
  const failure = start.kind === 'fail' ? start.detail : fastForward(wt, d.sha);
  const forward = decideReGateForward(job, d, { failureTail: failure === null ? null : tail(failure, 20) });
  if (forward.kind === 'throw') throw new Error(forward.message);
  // A missing note is not read: the decision starts a new one.
  const plan = decideReGate(job, d, { note: jobFileExists(job.id, forward.file) ? readJobFile(job.id, forward.file) : null });
  for (const file of plan.files) writeJobFile(job, file.name, file.content);
  Object.assign(job, plan.changes);
  delete job.hostCheck;
  transition(job, 'gate', plan.note);
  comment(job, plan.comment);
  return plan.message;
}

/** Acts on a decideHeadPin or base check outcome other than merge: re-gate, or wait for a person (decideMoveHead). */
export function moveHead(job: JobRecord, d: BaseMove, inMerge: boolean, prefix = ''): string {
  const plan = decideMoveHead(d, { inMerge, prefix });
  try {
    if (plan.step.kind === 'regate') return reGate(job, plan.step.decision);
    blockJob(job, plan.step.reason, plan.step.waitingFor);
  } catch (e) {
    const failed = decideReGateFailed(dig(e, 'message'));
    blockJob(job, failed.reason, failed.waitingFor);
  }
  if (plan.prevStage) job.prevStage = plan.prevStage;
  return plan.message;
}

/** The host will not merge yet: wait in 'host', so approve-human retries the merge once the host condition changes. */
function waitHost(job: JobRecord, hold: HostHold): string {
  const d = decideHostHold(job, { hold, now: Date.now() });
  job.hostCheck = d.hostCheck;
  blockJob(job, d.reason, d.waitingFor);
  job.prevStage = d.prevStage;
  return d.message;
}

/** The merge is approved and only the host's checks are still running: wait in approve, where `merge <id>` merges once they pass. */
function enterChecksWait(job: JobRecord, by: string, pending: HostPending): string {
  const d = decideChecksWait(job, { by, pending, cfg, now: Date.now() });
  if (d.first) {
    transition(job, 'approve', d.note);
    job.checksWait = { ...d.checksWait };
  }
  Object.assign(job, d.cleared);
  job.hostCheck = d.hostCheck;
  if (d.first) comment(job, d.comment);
  return d.message;
}

/**
 * Records a merge the host or git has made. `files` is read before a local merge removes the worktree. It stores
 * filesChanged and the first 300 changed paths (filesRecord).
 */
function recordMerged(job: JobRecord, by: string, files: string[] = changedFiles(job)): string {
  const d = decideRecordMerged(job, { by, files, size: treeSize(job.lastGate?.head), codeHostEnabled: codeHost.enabled, now: Date.now() });
  if (d.repoSize) job.repoSize = d.repoSize;
  cleanupWorktree(job);
  if (d.deleteBranch !== null) gitTry(['push', 'origin', '--delete', d.deleteBranch]);
  job.mergedBy = d.mergedBy;
  Object.assign(job, { filesChanged: d.files.filesChanged, changedPaths: [...d.files.changedPaths] });
  transition(job, 'merged', d.note);
  comment(job, d.comment);
  const issue = job.issue;
  // tellTicket calls this only for a job with a ticket.
  tellTicket(job, 'mark the ticket done', () => { if (issue) tracker.resolve(issue, { url: job.pr?.url ?? null }); });
  return d.message;
}

/** The landed commit's body: mergeMessage over the branch's non-merge commits from `pinned` not on the base, oldest first, read in the main checkout. Throws when git does. */
function landedBody(job: JobRecord, pinned: string): string {
  const commits = commitRecords(git(['log', '-z', '--no-merges', '--reverse', `--format=${COMMIT_LOG_FORMAT}`, pinned, `^${job.baseRef}`]));
  return mergeMessage({ jobId: job.id, commits });
}

/** repoSizeFrom's count of the tree at commit `head`, read from the object store; null when it cannot be read. Never throws. */
function treeSize(head: unknown): RepoSize | null {
  try {
    if (typeof head !== 'string' || !head) return null;
    // The empty tree's id, from git so it holds for SHA-1 and SHA-256 repositories alike; stdin is empty.
    const empty = gitTry(['hash-object', '-t', 'tree', '--stdin']);
    if (!empty.ok || !empty.out) return null;
    const diff = gitRaw(['diff', '--numstat', '-z', '--no-renames', '--no-textconv', '--no-ext-diff', empty.out, head]);
    return diff.ok ? repoSizeFrom(diff.out, cfg) : null;
  } catch {
    return null;
  }
}

/** The size the approval rules read for growth.budget (#510): the gated head's tree, measured only while the budget is on. */
export const budgetSize = (job: JobRecord) => (sizeBudget(cfg) === null ? null : treeSize(job.lastGate?.head));

/** Merges exactly the pinned head (job.lastGate.head), with mergeMessage as the landed commit's body (none for the rebase method), and records it only once the host or git says it merged. */
function doMerge(job: JobRecord, by: string): string {
  const start = decideDoMerge(job, { codeHostEnabled: codeHost.enabled });
  if (start.kind === 'throw') throw new Error(start.message);
  const { pinned } = start;
  const body = landedBody(job, pinned);
  if (start.kind === 'host') {
    const m = attempt(() => codeHost.merge(start.number, { method: cfg.approval.mergeMethod, head: pinned, body: hostText(job, body) }));
    const d = decideHostMerged(job, { ...hostInput(job, hostFacts(job)), ok: m.ok, errTail: tail(m.ok ? '' : m.err, 20), pinned });
    if (d.kind === 'record-merged') return recordMerged(job, by);
    if (d.kind === 'pending') return enterChecksWait(job, by, d.pending);
    if (d.kind === 'wait') return waitHost(job, d.hold);
    return hostMoved(job) ?? waitHost(job, d.otherwise);
  }
  const local = decideLocalMerge(job, { current: git(['branch', '--show-current']), body });
  if (local.kind === 'throw') throw new Error(local.message);
  const files = changedFiles(job);
  if (job.worktree !== null && pathExists(job.worktree)) gitTry(['worktree', 'remove', '--force', job.worktree]);
  const merged = decideLocalMerged(gitTry(['merge', '--no-ff', '-m', local.message, pinned]));
  if (merged.kind === 'abort') { gitTry(['merge', '--abort']); throw new Error(merged.message); }
  return recordMerged(job, by, files);
}

/** What the base check needs from git. Any git error throws, and the job is blocked rather than merged. */
function baseFacts(job: JobRecord): { target: string; facts: BaseCheckFacts } {
  // Only a remote base can have moved without this checkout knowing: fetch it.
  if (job.baseRef.startsWith('origin/')) gitTry(['fetch', 'origin', job.base]);
  const target = git(['rev-parse', '--verify', `${job.baseRef}^{commit}`]);
  const head = git(['rev-parse', '--verify', `${job.branch}^{commit}`]);
  const contained = decideBaseContained(gitTry(['merge-base', '--is-ancestor', target, head]));
  if (contained.kind === 'throw') throw new Error(contained.message);
  const worktree = job.worktree ? pathExists(job.worktree) : false;
  const gatedHead = job.lastGate?.head || null;
  // Whether the branch still builds on the gated head is asked only of a branch that moved from it.
  const keepsPinned = gatedHead && head !== gatedHead ? isAncestor(gatedHead, head) : null;
  return { target, facts: { gatedHead, head, keepsPinned, baseInHead: contained.baseInHead, worktree, merge: null, checks: null } };
}

/** The base moved: merge its tip into the branch and run the whole gate on the result, then decide again. */
function recheckBase(job: JobRecord, target: string, facts: BaseCheckFacts, message: string): { d: MergeRechecked; record: GateRecord | null } {
  const wt = worktreeOf(job);
  adoptAttribution(job);
  const m = gitTry(['merge', '--no-ff', '-m', message, target], wt);
  const next = decideRecheckMerge(job, { merged: m.ok, outputTail: tail(`${m.out}\n${m.err}`.trim()), target });
  let run: GateOutcome | null = null;
  if (next.kind === 'conflict') {
    gitTry(['merge', '--abort'], wt); // fails harmlessly when git refused to start the merge
    writeJobFile(job, next.file.name, next.file.content);
  } else run = runGate(job, next.file, next.title, { intro: next.intro, base: next.base });
  const head = git(['rev-parse', 'HEAD'], wt);
  const d = decideMergeRechecked(job, { facts, target, head, merged: m.ok, run: run && { pass: run.pass, skipped: run.record.skipped }, cfg });
  return { d, record: run && run.record };
}

/** Keeps the re-run gate record (the base check's), saves the job and updates the pull request; a push that fails throws unless `onPush` takes the error. */
function keepRecheck(job: JobRecord, record: GateRecord | null, note: string, onPush?: (e: unknown) => void): void {
  if (!record) throw new Error('The base check skipped a new check without running the gate.');
  job.lastGate = { ...record, rechecked: true };
  transition(job, job.stage, note);
  saveJob(job);
  if (!onPush) return openPr(job);
  try { openPr(job); } catch (e) { onPush(e); }
}

/**
 * The base re-check skipped a check the approved record did not: keep the re-run record, so the next approve-human
 * merges what the human was shown, update the pull request, and wait for a human. A failed push is added to the
 * reason, never put in its place.
 */
function holdNewSkip(job: JobRecord, d: Extract<MergeRechecked, { kind: 'hold-new-skip' }>, record: GateRecord | null): string {
  let pushed = '';
  keepRecheck(job, record, d.note, (e) => { pushed = String(dig(e, 'message')).trim(); });
  const hold = decideNewSkipHold(job, { reason: d.reason, pushed });
  blockJob(job, hold.reason, hold.waitingFor);
  job.prevStage = hold.prevStage;
  return hold.message;
}

/** Merges only what was checked and reviewed: the pinned head, after the base check (see decideBaseCheck) and, with a pull request, the host's own read (see decideHostMerge). A moved head re-gates; a host that will refuse waits. */
export function tryMerge(job: JobRecord, by: string): void {
  try {
    let view = hostFacts(job);
    // Read first: a queued merge that has landed is recorded, and a moved remote head is decided before the base check.
    const first = decideMergeHostFirst(job, hostInput(job, view));
    if (first.kind === 'record-merged') return report(job, recordMerged(job, by));
    const moved = first.kind === 'pin-remote' ? hostMoved(job) : null;
    if (moved) return report(job, moved);
    const { target, facts } = baseFacts(job);
    const base = decideMergeBase(job, { facts, target, cfg });
    if (base.kind === 'throw') throw new Error(base.message);
    const d = base.kind === 'recheck' ? recheckBase(job, target, facts, base.mergeMessage) : { d: base, record: null };
    const step = d.d;
    if (step.kind === 'hold-new-skip') return report(job, holdNewSkip(job, step, d.record));
    if (step.kind === 'build') {
      Object.assign(job, step.changes);
      transition(job, 'build', step.note);
      comment(job, step.comment);
      return report(job, step.message);
    }
    if (step.kind === 'move-head') return report(job, moveHead(job, step.decision, true));
    if (step.kind === 'merge-rechecked') {
      keepRecheck(job, d.record, step.note);
      view = hostFacts(job);
    }
    const host = decideMergeHost(job, hostInput(job, view));
    const stop = host.kind === 'pin-remote' ? hostMoved(job) : host.kind === 'wait' ? waitHost(job, host.hold) : host.kind === 'pending' ? enterChecksWait(job, by, host.pending) : null;
    if (stop) return report(job, stop);
    return report(job, doMerge(job, by));
  } catch (e) {
    const failed = decideMergeFailed({ detail: String(dig(e, 'stderr') || dig(e, 'message')).trim() });
    blockJob(job, failed.reason, failed.waitingFor);
    job.prevStage = failed.prevStage;
    return report(job, failed.message);
  }
}
