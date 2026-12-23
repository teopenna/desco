// Part of factory/lib/core.mts, split by area: the commands area (#588), what the approve, merge and approve-human
// commands of the job program decide. Each runs something a later decision reads (a file, the merge lock, the host),
// so their decisions come in phases; the merge they end in is decided in merge.mts. The commands
// (factory/cli/job/approve.mts) only apply them. Callers import from core.mts.
import { LINE_BREAKERS } from '../base.mts';
import { HOST_POLL_MS, decideHostMerge, hostWaitSlice, waitingOnChecks } from '../host.mts';
import { decideApproval, isCodeDecision } from '../review.mts';
import { budgetGrant } from '../budget.mts';
import { dig, isOneOf } from '../values.mts';
import type { Config } from '../config-types.mts';
import type { CommandJob, FlagInput, Refusal } from './feedback.mts';

/** A refusal or a message whose text ends in the job's NEXT hint (nextHint), which the command reads only when it is shown: `lead` then the hint. */
export interface HintedMessage {
  readonly kind: 'refuse-hinted' | 'say-hinted';
  readonly lead: string;
}

/** What the approver may recommend. */
export type ApproveRecommendation = 'merge' | 'escalate';

/** What the approve command gathers first: the stage refusal (stageRefusal(job, 'approve')), `--decision`, and the job program's name. */
export interface ApproveStartInput {
  readonly stageRefusal: string | null;
  readonly decision: FlagInput;
  readonly self: string;
}

/** The first phase's answer: a refusal, or the approver's decision.md to read. */
export type ApproveStart = Refusal | { readonly kind: 'read-decision'; readonly recommendation: ApproveRecommendation; readonly file: 'decision.md' };

/**
 * Decides whether the approver's recommendation can be recorded at all: refused out of approve, on a merge already
 * approved and only waiting for the host's checks (merge runs that), and for a --decision other than merge or
 * escalate; otherwise names decision.md to read.
 */
export function decideApproveStart(job: CommandJob, input: ApproveStartInput): ApproveStart {
  if (input.stageRefusal !== null) return { kind: 'refuse', message: input.stageRefusal };
  if (waitingOnChecks(job)) return { kind: 'refuse', message: `Job ${job.id} is waiting for the host's checks, and its merge is already approved (by ${job.checksWait?.by}). Run: ${input.self} merge ${job.id}` };
  if (!isOneOf(['merge', 'escalate'], input.decision)) return { kind: 'refuse', message: '--decision must be merge or escalate' };
  return { kind: 'read-decision', recommendation: input.decision, file: 'decision.md' };
}

/**
 * Decides whether decision.md (`text`: its text, '' when unreadable, null when missing from the job folder `dir`)
 * stands as the approver's: refused when it is missing or the factory wrote it itself.
 */
export function decideApproveFile(input: { readonly text: string | null; readonly dir: string }): Refusal | { readonly kind: 'gather' } {
  if (input.text === null) return { kind: 'refuse', message: `decision.md is missing from ${input.dir}. The approver must write it before its recommendation is recorded.` };
  if (isCodeDecision(input.text)) return { kind: 'refuse', message: 'decision.md was written by the factory, not the approver. The approver must write its own decision.md before its recommendation is recorded.' };
  return { kind: 'gather' };
}

/** The approval record the approve command writes, as job.approval holds it, in this key order. */
export interface ApproverApproval {
  readonly decidedBy: 'approver';
  readonly round: number;
  readonly recommendation: ApproveRecommendation;
  readonly reason: string;
  readonly escalations: readonly string[];
  readonly at: string;
}

/** What the approval reads: the recommendation, `--reason`, the paths the gated head changes (null: unreadable), the tree's size, the config and the time. */
export interface ApproveRecordInput {
  readonly recommendation: ApproveRecommendation;
  readonly reason: FlagInput;
  readonly files: readonly string[] | null;
  readonly size: unknown;
  readonly cfg: Config;
  readonly now: number;
}

/** The approval to record, then the merge (by the factory) or the escalation to a human. */
export interface ApproveRecord {
  readonly approval: ApproverApproval;
  readonly then: { readonly kind: 'merge'; readonly by: 'factory' } | { readonly kind: 'escalate'; readonly reason: string; readonly waitingFor: 'approval'; readonly message: string };
}

/**
 * Decides what the approver's recommendation does (decideApproval): it is recorded, and the job merges when every
 * rule allows it, or waits for a human with the rules' reasons and the approver's own.
 */
export function decideApproveRecord(job: CommandJob, input: ApproveRecordInput): ApproveRecord {
  const verdict = decideApproval({ job, recommendation: input.recommendation, files: input.files, size: input.size }, input.cfg);
  const reason = input.reason === true ? '' : input.reason || '';
  const approval: ApproverApproval = { decidedBy: 'approver', round: job.round, recommendation: input.recommendation, reason, escalations: verdict.reasons, at: new Date(input.now).toISOString() };
  if (verdict.merge) return { approval, then: { kind: 'merge', by: 'factory' } };
  const why = [...verdict.reasons, reason].filter(Boolean).join('. ');
  return { approval, then: { kind: 'escalate', reason: `Approval needed: ${why}.${job.pr ? ` Review ${job.pr.url}` : ''}`, waitingFor: 'approval', message: 'Escalated to a human.' } };
}

/** Why `merge` cannot run this job: a refusal, one that ends in the job's NEXT hint, or none (take the merge lock). */
function mergeRefusal(job: CommandJob, input: { readonly stageRefusal: string | null; readonly codeHostEnabled: boolean }): Refusal | HintedMessage | null {
  if (input.stageRefusal !== null) return { kind: 'refuse', message: input.stageRefusal };
  if (!waitingOnChecks(job)) return { kind: 'refuse-hinted', lead: `Job ${job.id} is not waiting for the host's checks, so there is nothing to merge.\n` };
  if (!input.codeHostEnabled || !job.pr) return { kind: 'refuse', message: `Job ${job.id} is waiting for the host's checks, but the host cannot be read here (GitHub is off or there is no pull request). Run merge where gh works, or reject the job.` };
  return null;
}

/** Decides whether `merge` can run this job: only one in approve that waits for the host's checks, with a pull request on an enabled code host. */
export function decideMergeStart(job: CommandJob, input: { readonly stageRefusal: string | null; readonly codeHostEnabled: boolean }): Refusal | HintedMessage | { readonly kind: 'lock' } {
  return mergeRefusal(job, input) ?? { kind: 'lock' };
}

/** When the run that holds a merge.lock (its text) began, as the message shows it. */
function lockStarted(text: string): string {
  let at: unknown;
  try { at = dig(JSON.parse(text), 'at'); } catch { /* an unreadable lock: when its run started is unknown */ }
  return typeof at === 'string' ? at.replace(LINE_BREAKERS, ' ').slice(0, 40) : 'at an unknown time';
}

/** What the lock decision reads: the text of a live run's merge.lock (null: this run took it), the job program's name, the config and the time. */
export interface MergeLockInput {
  readonly heldText: string | null;
  readonly self: string;
  readonly cfg: Config;
  readonly now: number;
}

/** Another run holds the lock, so this one says so and does nothing; or this run watches the host's checks for `sliceMs` from the wait's `since` and `by`. */
export type MergeLock =
  | { readonly kind: 'say'; readonly message: string }
  | { readonly kind: 'watch'; readonly since: string | undefined; readonly by: string | undefined; readonly sliceMs: number };

/**
 * Decides what `merge` does once it asked for the job's merge.lock: when a live run holds it, nothing; otherwise it
 * watches the host's checks for one slice (hostWaitSlice: at most HOST_WATCH_SLICE_MS, never past the wait's deadline).
 */
export function decideMergeLock(job: CommandJob, input: MergeLockInput): MergeLock {
  if (input.heldText !== null) {
    return {
      kind: 'say',
      message: `Another merge run is already waiting for this job's checks; nothing was done.\n[${job.id}] stage=${job.stage} round=${job.round}\n`
        + `NEXT: another merge run is already waiting for this job's checks (started ${lockStarted(input.heldText)}). Advance other jobs; run ${input.self} merge ${job.id} again once that run has ended.`,
    };
  }
  // decideMergeStart passed, so the job waits on checks and checksWait is there (waitingOnChecks).
  const { since, by } = job.checksWait ?? {};
  return { kind: 'watch', since, by, sliceMs: hostWaitSlice({ now: input.now, since }, input.cfg) };
}

/** What one watch of the host's checks read: a fresh host view (hostFacts), the wait facts, the config, the time this watch took and the time left. */
export interface MergeWatchInput {
  readonly view: unknown;
  readonly wait: unknown;
  readonly cfg: Config;
  readonly spentMs: number;
  readonly leftMs: number;
}

/**
 * Decides, after one watch of the host's checks, whether `merge` stops watching (the host no longer shows them
 * running) or watches again after a pause, so two reads of the host are at least HOST_POLL_MS apart. How the code
 * host's watch ended decides nothing: only a fresh read of the host does.
 */
export function decideMergeWatch(job: CommandJob, input: MergeWatchInput): { readonly kind: 'stop' } | { readonly kind: 'watch'; readonly sleepMs: number } {
  if (decideHostMerge(input.view, job.lastGate?.head, 'merge', input.wait, input.cfg).next !== 'pending') return { kind: 'stop' };
  return { kind: 'watch', sleepMs: input.spentMs < HOST_POLL_MS ? Math.min(HOST_POLL_MS - input.spentMs, input.leftMs) : 0 };
}

/**
 * Decides what `merge` does with the job reloaded after its watch (`fresh`): it merges, by whoever approved it, only
 * when the job still waits for the same approval (`since` and `by` as the watch began) and could still be merged here;
 * otherwise it says the job changed and merges nothing.
 */
export function decideMergeResume(fresh: CommandJob, input: { readonly since: string | undefined; readonly by: string | undefined; readonly codeHostEnabled: boolean }): { readonly kind: 'merge'; readonly by: string } | HintedMessage {
  const refused = !waitingOnChecks(fresh) || !input.codeHostEnabled || !fresh.pr;
  if (refused || fresh.checksWait?.since !== input.since || fresh.checksWait?.by !== input.by) {
    return { kind: 'say-hinted', lead: `The job changed while merge was waiting; nothing was merged.\n[${fresh.id}] stage=${fresh.stage} round=${fresh.round}\n` };
  }
  return { kind: 'merge', by: String(fresh.checksWait?.by) };
}

/** What approve-human gathers: the stage refusal (stageRefusal(job, 'needs-human')), the job program's name, the config and the time. */
export interface ApproveHumanInput {
  readonly stageRefusal: string | null;
  readonly self: string;
  readonly cfg: Config;
  readonly now: number;
}

/** A human's approval: resume into a stage (budget, pick), approve the plan, accept the recommended answers, or merge. */
export type ApproveHumanDecision =
  | Refusal
  | {
    readonly kind: 'resume';
    /** Assigned in this key order before the move. */
    readonly changes: { readonly budgetGrants?: readonly unknown[]; readonly blockedReason: null; readonly waitingFor: null };
    readonly to: string;
    readonly note: string;
    readonly comment: string;
    readonly message: string;
  }
  | {
    readonly kind: 'plan';
    readonly changes: { readonly planApproved: true; readonly blockedReason: null; readonly waitingFor: null };
    readonly note: string;
    readonly comment: string;
    readonly message: string;
  }
  | { readonly kind: 'answers'; readonly by: 'human'; readonly message: string }
  | { readonly kind: 'merge'; readonly by: 'human' };

/**
 * Decides what a human's approval of a blocked job does, by what it waits for: a stopped budget resumes the stage it
 * left with a fresh cap, a plan goes to build, the spec check's recommended answers are accepted, an approval or host
 * wait at approve merges, and a pick starts intake. Anything else has nothing to approve.
 */
export function decideApproveHuman(job: CommandJob, input: ApproveHumanInput): ApproveHumanDecision {
  if (input.stageRefusal !== null) return { kind: 'refuse', message: input.stageRefusal };
  const waiting = job.waitingFor;
  if (waiting === 'budget') {
    // blockJob records the stage it left; a job without one has nowhere to resume (#596).
    if (!job.prevStage) return { kind: 'refuse', message: `Job ${job.id} records no stage to resume into. Use: ${input.self} feedback ${job.id} "<guidance>" --to <stage>` };
    return {
      kind: 'resume',
      // A fresh cap from what the job has spent so far, for the stage that was about to run.
      changes: { budgetGrants: [...(Array.isArray(job.budgetGrants) ? job.budgetGrants : []), budgetGrant(job, input.cfg, input.now)], blockedReason: null, waitingFor: null },
      // blockJob moved the job to needs-human, so prevStage names the stage it left.
      to: String(job.prevStage),
      note: 'budget raised by a human',
      comment: 'spending cap raised by a human. Continuing.',
      message: 'Budget raised: the job continues with a fresh cap.',
    };
  }
  if (waiting === 'plan') {
    return { kind: 'plan', changes: { planApproved: true, blockedReason: null, waitingFor: null }, note: 'plan approved by human', comment: 'plan approved by a human. Building.', message: 'Plan approved.' };
  }
  if (waiting === 'answers' && job.prevStage === 'grill') return { kind: 'answers', by: 'human', message: 'Recommended answers accepted. The spec writer will fold them in.' };
  if ((waiting === 'approval' || waiting === 'host') && job.prevStage === 'approve') return { kind: 'merge', by: 'human' };
  if (waiting === 'pick') {
    return { kind: 'resume', changes: { blockedReason: null, waitingFor: null }, to: 'intake', note: 'pick approved by human', comment: 'pick approved by a human. Starting intake.', message: 'Pick approved.' };
  }
  return { kind: 'refuse', message: `This job was blocked during "${job.prevStage}", so there is nothing to approve. Reply with: ${input.self} feedback ${job.id} "<guidance>"` };
}
