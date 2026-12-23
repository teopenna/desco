// Part of factory/lib/core.mts, split by area: the commands area (#588), what the verdict command of the job program
// decides, the review loop brake included. The command runs things whose outcome a later decision reads (a push, the
// host, a remote head), so its decisions come in phases: each takes the job as it is then and the facts gathered so
// far, and returns what to gather or do next. The command (factory/cli/job/review.mts) only applies them.
import { isOneOf } from '../values.mts';
import { afterReviews, decideApprover, isCodeDecision, renderCodeDecision } from '../review.mts';
import { roundReviewers } from '../review-loop.mts';
import { decideHostMerge } from '../host.mts';
import { checkReview, reviewFindings } from '../grill/index.mts';
import { citationBlobPaths, contradictedCitations, unbackedRunClaims } from '../spec/index.mts';
import { detectedSloppy } from '../spend/index.mts';
import type { Config } from '../config-types.mts';
import type { HeadPinDecision, HostMergeDecision } from '../host.mts';
import type { DetectedSloppy } from '../spend/index.mts';
import type { Job, JobVerdict } from '../types.mts';
import type { CommandJob, FlagInput, JobFileWrite, Refusal } from './feedback.mts';

/** A job as the verdict decisions read it: a CommandJob with its planned reviewers. */
export type ReviewCommandJob = CommandJob & { readonly reviewers: readonly { readonly name: string }[] };

/** A verdict the command can record. */
export type VerdictValue = 'pass' | 'fail';

/** A refusal that first records the sloppy work it found on the job as it is on disk (refuseSloppy). */
export interface SloppyRefusal {
  readonly kind: 'refuse-sloppy';
  readonly found: readonly DetectedSloppy[];
  readonly message: string;
}

/** What the verdict command gathers first: the stage refusal (stageRefusal(job, 'review')) and the words after the job. */
export interface VerdictStartInput {
  readonly stageRefusal: string | null;
  readonly name: string | undefined;
  readonly verdict: string | undefined;
}

/** The first phase's answer: a refusal, or the reviewer's file to read. */
export type VerdictStart = Refusal | { readonly kind: 'read'; readonly name: string; readonly verdict: VerdictValue; readonly file: string };

/**
 * Decides whether a verdict can be recorded at all: refused when the job is not in review, the name is not one of
 * its reviewers or not on this round's panel, or the verdict is not pass or fail; otherwise names the file to read.
 */
export function decideVerdictStart(job: ReviewCommandJob, input: VerdictStartInput): VerdictStart {
  if (input.stageRefusal !== null) return { kind: 'refuse', message: input.stageRefusal };
  const { name, verdict } = input;
  if (name === undefined) return { kind: 'refuse', message: 'Usage: verdict <job> <reviewer> <pass|fail>' };
  if (!job.reviewers.some((r) => r.name === name)) return { kind: 'refuse', message: `"${name}" is not a reviewer on this job. Reviewers: ${job.reviewers.map((r) => r.name).join(', ')}` };
  const panel = roundReviewers({ ...job, reviewers: [...job.reviewers] });
  if (!panel.some((r) => r.name === name)) return { kind: 'refuse', message: `"${name}" is not on the round ${job.round} review panel. Reviewers this round: ${panel.map((r) => r.name).join(', ')}` };
  if (!isOneOf(['pass', 'fail'], verdict)) return { kind: 'refuse', message: 'Verdict must be pass or fail' };
  return { kind: 'read', name, verdict, file: `review-${job.round}-${name}.md` };
}

/** What the second phase reads: the first phase's answer and the file's text, null when the file is missing. */
export interface VerdictReviewInput {
  readonly name: string;
  readonly verdict: VerdictValue;
  readonly file: string;
  readonly text: string | null;
  /** The job folder, as the missing-file refusal names it. */
  readonly dir: string;
}

/** The second phase's answer: a refusal, or the file accepted, with the head whose tree its citations are read at (null: not checked). */
export type VerdictReview = SloppyRefusal | { readonly kind: 'accept'; readonly text: string; readonly citationsAt: string | null };

/** Whether `name` already has a verdict this round: only a reviewer's first accepted file in a round is judged. */
const judged = (job: CommandJob, name: string): boolean => Object.hasOwn(job.verdicts?.[job.round] ?? {}, name);

/**
 * Decides whether the reviewer's file can be recorded as the verdict: refused (as sloppy work) when it is missing,
 * when it contradicts the verdict, or, for a reviewer's first file this round, when it claims a run with nothing to
 * show for it. A first file is then checked for contradicted citations at the gated head, unless the gate stopped
 * on a base conflict or recorded no head.
 */
export function decideVerdictReview(job: CommandJob, input: VerdictReviewInput): VerdictReview {
  const { name, verdict, file, text } = input;
  if (text === null) return { kind: 'refuse-sloppy', found: detectedSloppy('verdict', { missing: true, reviewer: name }), message: `${file} is missing from ${input.dir}. The reviewer must write its findings there first.` };
  const refused = checkReview(text, verdict);
  if (refused.length) return { kind: 'refuse-sloppy', found: detectedSloppy('verdict', { reviewer: name, problems: refused }), message: `${file} cannot be recorded as ${verdict}:\n${refused.map((p) => `- ${p.message}`).join('\n')}\nRe-run the ${name} reviewer, or record the verdict its file states.` };
  if (judged(job, name)) return { kind: 'accept', text, citationsAt: null };
  // A claim that a run happened, with nothing behind it, is refused like an empty "What I checked" (lesson L117).
  const claims = unbackedRunClaims({ document: 'review', text, checks: job.lastGate?.checks ?? null });
  if (claims.length) return { kind: 'refuse-sloppy', found: detectedSloppy('run-claims', { document: 'review', reviewer: name, claims }), message: `${file} cannot be recorded: its "What I checked" says something ran with nothing to show it did:\n${claims.map((c) => `- line ${c.line} claims ${c.kind === 'tests' ? 'tests' : 'a command'} ran: give the count, the exit code or a printed line of your own run in the same item, or a fenced block of its output right after it`).join('\n')}\nRe-run the ${name} reviewer.` };
  const head = job.lastGate?.head;
  return { kind: 'accept', text, citationsAt: typeof head === 'string' && !job.lastGate?.conflict ? head : null };
}

/** The paths a review cites in the tree `files` (null: the tree could not be read): the blobs to read for its citations. */
export function verdictCitedPaths(text: string, files: readonly string[] | null): string[] {
  return citationBlobPaths({ document: 'review', text, files });
}

/** The citation facts read at the head: the tree's files (null: unreadable), the paths the job changed (null: unreadable), the cited blobs. */
export interface CitationFacts {
  readonly files: readonly string[] | null;
  readonly changed: readonly string[] | null;
  readonly blobs: Readonly<Record<string, string>>;
}

/** What the third phase reads: the accepted file, `--summary`, the citation facts (null when not checked), the time and the config. */
export interface VerdictRecordInput {
  readonly name: string;
  readonly verdict: VerdictValue;
  readonly file: string;
  readonly text: string;
  readonly summary: FlagInput;
  readonly citations: CitationFacts | null;
  readonly cfg: Config;
  /** The time the verdict is stamped with, in ms. */
  readonly now: number;
}

/** A failed review charged to the build stage. */
export interface ReviewMistake {
  readonly stage: 'build';
  readonly kind: string;
  readonly detail: string;
}

/** What follows a recorded verdict. */
export type VerdictFollowUp =
  | { readonly kind: 'wait'; readonly message: string }
  | { readonly kind: 'approve'; readonly reviewSignatures: readonly never[] }
  | { readonly kind: 'stall'; readonly sloppy: readonly DetectedSloppy[]; readonly reason: string; readonly message: string }
  | { readonly kind: 'exhausted'; readonly reason: string; readonly message: string }
  | { readonly kind: 'rework'; readonly comment: string; readonly round: number; readonly note: string; readonly message: string };

/**
 * The third phase's answer, applied in this order: the citation sloppy work (null: none checked, so nothing is
 * recorded, not even an empty list), the round's verdicts, the mistake, the review signatures (null: left as they
 * are), then what follows.
 */
export interface VerdictRecord {
  readonly sloppy: readonly DetectedSloppy[] | null;
  readonly verdicts: { readonly round: number; readonly entries: Readonly<Record<string, JobVerdict>> };
  readonly mistake: ReviewMistake | null;
  readonly reviewSignatures: readonly unknown[] | null;
  readonly then: VerdictFollowUp;
}

/** The round's verdicts as `name verdict`, joined. */
const roundSummary = (verdicts: Readonly<Record<string, JobVerdict>> | undefined): string => Object.entries(verdicts ?? {}).map(([n, v]) => `${n} ${v.verdict}`).join(', ');

/**
 * Decides what an accepted verdict records and where the round goes: the verdict joins the round's, a fail is
 * charged to the build as a mistake, and once every reviewer on the panel has reported the job is approved, stopped
 * by the loop brake (a round that fails the same way as the last), stopped at the round cap, or sent back to build.
 */
export function decideVerdictRecord(job: ReviewCommandJob, input: VerdictRecordInput): VerdictRecord {
  const { name, verdict, file, text, citations } = input;
  const sloppy = citations === null ? null : detectedSloppy('citations', {
    document: 'review', reviewer: name,
    contradicted: contradictedCitations({ document: 'review', text, files: citations.files, changed: citations.changed, blobs: citations.blobs }),
  });
  const summary = input.summary === true ? '' : input.summary || '';
  const entries: Record<string, JobVerdict> = {
    ...(job.verdicts?.[job.round] || {}),
    [name]: { verdict, at: new Date(input.now).toISOString(), summary, commit: job.lastGate?.head ?? null, ...(verdict === 'fail' ? { repeated: reviewFindings(text).filter((f) => f.repeats === true).map((f) => f.n) } : {}) },
  };
  const mistake: ReviewMistake | null = verdict === 'fail' ? { stage: 'build', kind: `review-fail:${name}`, detail: input.summary === true ? file : input.summary || file } : null;
  const result = afterReviews({ ...job, reviewers: [...job.reviewers], verdicts: { ...job.verdicts, [job.round]: entries } }, input.cfg);
  const reviewSignatures = 'record' in result && result.record ? [...(Array.isArray(job.reviewSignatures) ? job.reviewSignatures : []), result.record] : null;
  const recorded = (then: VerdictFollowUp): VerdictRecord => ({ sloppy, verdicts: { round: job.round, entries }, mistake, reviewSignatures, then });
  if (!result.done) return recorded({ kind: 'wait', message: `Recorded ${name}: ${verdict}. Waiting on: ${result.pending.join(', ')}.` });
  // A passing round ends the problem, as a passing gate does: a later failed round compares with nothing.
  if (result.stage === 'approve') return recorded({ kind: 'approve', reviewSignatures: [] });
  if (result.stage === 'needs-human' && result.stall) {
    return recorded({ kind: 'stall', sloppy: detectedSloppy('review-loop', { rules: result.stall.rules, failed: result.failed }), reason: result.reason, message: 'Review FAILED the same way twice: not converging.' });
  }
  if (result.stage === 'needs-human') return recorded({ kind: 'exhausted', reason: result.reason, message: 'Review rounds exhausted.' });
  return recorded({
    kind: 'rework',
    comment: `round ${job.round} review: ${roundSummary(entries)}. Sending back to the builder.`,
    round: result.round,
    note: `rework after review: ${result.failed.join(', ')}`,
    message: `Review failed (${result.failed.join(', ')}). The builder must address review-${result.round - 1}-*.md.`,
  });
}

/** What becomes of an earlier round's code-written decision: whether its decision.md is removed, and its approval record dropped. */
export interface CodeDecisionClear {
  readonly removeFile: boolean;
  readonly dropApproval: boolean;
}

/**
 * Decides whether an earlier round's code-written decision.md (`decisionText`, '' when there is none) and its
 * approval record are removed, so neither outlives the round that wrote them.
 */
export function decideCodeDecisionClear(job: CommandJob, decisionText: string): CodeDecisionClear {
  return { removeFile: isCodeDecision(decisionText), dropApproval: job.approval?.decidedBy === 'code' };
}

/** A head-pin outcome that moves the job: re-gate, or wait for a person. */
export type HeadMove = Exclude<HeadPinDecision, { readonly next: 'merge' }>;

/** Why openPr threw: whether a push was refused, the error's message, and the last lines of git's output. */
export interface PushFailure {
  readonly push: boolean;
  readonly message: string;
  /** tail(String(detail), 5) of what git said. */
  readonly detailTail: string;
}

/** The job blocked for approval because its pull request could not be opened. */
export interface PushBlock {
  readonly kind: 'block';
  readonly reason: string;
  readonly waitingFor: 'approval';
  readonly message: string;
}

/** A head-pin outcome acted on like a moved head after a refused push, its reason prefixed with `prefix`. */
export interface PushMoveHead {
  readonly kind: 'move-head';
  readonly decision: HeadMove;
  readonly prefix: string;
}

const pushBlock = (failure: PushFailure): PushBlock => ({ kind: 'block', reason: `All reviews passed but the pull request could not be opened: ${failure.message}`, waitingFor: 'approval', message: 'Could not open the pull request.' });

/**
 * Decides, when openPr threw, whether the remote head is read: only for a push the remote refused on a job with a pull
 * request, which may mean the branch moved during review. Anything else blocks the job for approval.
 */
export function decidePushRefusedStart(job: CommandJob, failure: PushFailure): { readonly kind: 'read-remote' } | PushBlock {
  return failure.push && job.pr ? { kind: 'read-remote' } : pushBlock(failure);
}

/**
 * Decides, from the remote head ('' when it could not be read) and whether it descends from the gated head (read only
 * for a head that was read), whether the remote head is pinned: unless it is a readable head that keeps the gated one.
 */
export function decidePushRefusedRemote(failure: PushFailure, remote: { readonly head: string; readonly ancestor: boolean | null }): { readonly kind: 'pin-remote'; readonly remote: string } | PushBlock {
  return remote.head && remote.ancestor === true ? pushBlock(failure) : { kind: 'pin-remote', remote: remote.head };
}

/** Decides what the pinned remote head does: a move other than merge is acted on like a moved head; a merge blocks the job. */
export function decidePushRefusedPin(failure: PushFailure, pin: HeadPinDecision): PushMoveHead | PushBlock {
  return pin.next !== 'merge' ? { kind: 'move-head', decision: pin, prefix: `Push refused: ${failure.detailTail} ` } : pushBlock(failure);
}

/** The host check's record, as job.hostCheck holds it. */
export type HostCheckRecord = NonNullable<Job['hostCheck']>;

/** The approval: the host check to record (null: the host was not asked), and the comment to post once the job is in approve. */
export interface HostApproval {
  readonly kind: 'approve';
  readonly hostCheck: HostCheckRecord | null;
  readonly comment: string;
}

/** A moved head the host check found: re-gate, or wait for a person. */
export interface HostMoveHead {
  readonly kind: 'move-head';
  readonly decision: HeadMove;
}

/** The approval comment: the round's verdicts, the pull request and what the host said. */
function approval(job: CommandJob, hostCheck: HostCheckRecord | null, host: string): HostApproval {
  return { kind: 'approve', hostCheck, comment: `round ${job.round} reviews all passed (${roundSummary(job.verdicts?.[job.round])}).${job.pr ? ` Pull request: ${job.pr.url}` : ''}${host}` };
}

/** The host check of decideHostMerge's answer `h` (head-moved resolved), and what the comment says of it. */
function hostApproval(job: CommandJob, h: Exclude<HostMergeDecision, { readonly next: 'head-moved' }>, view: unknown, now: number): HostApproval {
  // A wait carries the host's rule and reason; a merge carries at most a note.
  const held = h.next === 'wait' || h.next === 'pending' ? h : null;
  const note = h.next === 'merge' ? h.note : undefined;
  const hostCheck: HostCheckRecord = { at: new Date(now).toISOString(), when: 'approve', next: h.next, rule: held?.rule ?? null, reason: held?.reason ?? null, nextStep: held?.nextStep ?? null, blockers: held?.blockers ?? [], note: note ?? null };
  const host = held && h.next === 'wait' ? ` The host will refuse the merge: ${held.reason}`
    : h.next === 'pending' ? " The host's checks are still running; the merge will wait for them." : view === null ? ' The host could not be read.' : '';
  return approval(job, hostCheck, host);
}

/** Decides whether the host is asked about an approved job's pull request: only for a job with one on an enabled code host. */
export function decideApproveHostStart(job: CommandJob, input: { readonly codeHostEnabled: boolean }): { readonly kind: 'read-host' } | HostApproval {
  return job.pr && input.codeHostEnabled ? { kind: 'read-host' } : approval(job, null, '');
}

/** What the host check reads: hostFacts(job), waitFacts(job, null), the config and the time it is stamped with, in ms. */
export interface ApproveHostInput {
  readonly view: unknown;
  readonly wait: unknown;
  readonly cfg: Config;
  readonly now: number;
}

/**
 * Decides what the host's view of the pull request does: a host that shows another head has the remote head pinned;
 * otherwise its answer is recorded and the approval comment says whether it will refuse the merge, is still running
 * checks, or could not be read.
 */
export function decideApproveHost(job: CommandJob, input: ApproveHostInput): { readonly kind: 'pin-remote' } | HostApproval {
  const h = decideHostMerge(input.view, job.lastGate?.head, 'approve', input.wait, input.cfg);
  return h.next === 'head-moved' ? { kind: 'pin-remote' } : hostApproval(job, h, input.view, input.now);
}

/** Decides what the pinned remote head does once the host showed another head: a move is acted on; a merge means the host's view was stale. */
export function decideApproveHostPinned(job: CommandJob, input: { readonly view: unknown; readonly pin: HeadPinDecision; readonly now: number }): HostMoveHead | HostApproval {
  if (input.pin.next !== 'merge') return { kind: 'move-head', decision: input.pin };
  return hostApproval(job, { next: 'merge', note: "the host's view was stale" }, input.view, input.now);
}

/** What the approver decision reads: the paths the gated head changes (null: unreadable), the tree's size, and the config. */
export interface VerdictApproverInput {
  readonly files: readonly string[] | null;
  readonly size: unknown;
  readonly cfg: Config;
}

/** Whether the approver runs, or the rules already need a human: then the factory's own decision.md is written. */
export type VerdictApprover =
  | { readonly kind: 'report'; readonly message: string }
  | { readonly kind: 'escalate'; readonly file: JobFileWrite; readonly reasons: readonly string[] };

/**
 * Decides whether an approved job's approver runs: it does unless a rule already sends the job to a human, and then
 * the factory writes its own decision.md listing those rules.
 */
export function decideVerdictApprover(job: CommandJob, input: VerdictApproverInput): VerdictApprover {
  const approver = decideApprover({ job, files: input.files, size: input.size }, input.cfg);
  if (approver.run) return { kind: 'report', message: 'All reviewers passed.' };
  return { kind: 'escalate', file: { name: 'decision.md', content: renderCodeDecision(job, approver.reasons) }, reasons: approver.reasons };
}

/** The approval record a code-decided escalation writes, as job.approval holds it. */
export interface CodeApproval {
  readonly decidedBy: 'code';
  readonly recommendation: null;
  readonly reason: '';
  readonly escalations: readonly string[];
  readonly round: number;
  readonly at: string;
}

/** An escalation by the rules: the approval to record, then the job blocked for approval with `reason`, and `message` reported. */
export interface VerdictEscalation {
  readonly approval: CodeApproval;
  readonly reason: string;
  readonly waitingFor: 'approval';
  readonly message: string;
}

/**
 * Decides how a job the rules escalate waits for a human: the approval is recorded as decided by code, and a
 * decision.md that could not be written (`writeError`, null when it was) is noted in the reason, not fatal: the pull
 * request is already pushed, and the outcome does not depend on the file.
 */
export function decideVerdictEscalation(job: CommandJob, input: { readonly reasons: readonly string[]; readonly writeError: { readonly code: unknown } | null; readonly now: number }): VerdictEscalation {
  const note = input.writeError === null ? '' : ` decision.md could not be written (${input.writeError.code || 'error'}).`;
  return {
    approval: { decidedBy: 'code', recommendation: null, reason: '', escalations: input.reasons, round: job.round, at: new Date(input.now).toISOString() },
    reason: `Approval needed: ${input.reasons.join('. ')}. The approver did not run: the rules already need a human.${note}${job.pr ? ` Review ${job.pr.url}` : ''}`,
    waitingFor: 'approval',
    message: 'All reviewers passed. Escalated to a human by the rules; the approver did not run.',
  };
}
