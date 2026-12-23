// Part of factory/lib/core.mts, split by area: the commands area (#588), what the feedback, block and reject commands
// of the job program decide. Each function takes the job and the facts its command gathered, and returns what the
// command must do, in order; the command (factory/cli/job/feedback.mts) only applies it. Callers import from core.mts.
import { TERMINAL } from '../config/index.mts';
import { budgetGrant } from '../budget.mts';
import { isOneOf } from '../values.mts';
import type { Config } from '../config-types.mts';
import type { TicketId } from '../tickets.mts';
import type { Job } from '../types.mts';

/** A job as these decisions read it: job.json as the job program loads it, never changed here. */
export type CommandJob = Readonly<Job & { id: string; stage: string; branch: string; round: number; specRound: number }>;

/** A command-line flag's value: its text, true when bare, undefined when absent. */
export type FlagInput = string | true | undefined;

/** A command that does nothing but stop with `message`. */
export interface Refusal {
  readonly kind: 'refuse';
  readonly message: string;
}

/** A job file to write: its name in the job folder and its text. */
export interface JobFileWrite {
  readonly name: string;
  readonly content: string;
}

/** A mistake to record on the job: the stage it is charged to (as the job holds it, so possibly null or absent), its kind and its detail. */
export interface MistakeRecord {
  readonly stage: string | null | undefined;
  readonly kind: 'human-answer' | 'human-correction';
  readonly detail: string;
}

/** The stages feedback can resume a job into. */
export type ResumeStage = 'intake' | 'design' | 'spec' | 'acceptance' | 'build';
const RESUME_STAGES: readonly ResumeStage[] = ['intake', 'design', 'spec', 'acceptance', 'build'];

/**
 * The fields a resume assigns first, in this key order (a key the job lacks is added in this order to job.json). A
 * field that is absent here is left as it is.
 */
export interface ResumeChanges {
  readonly budgetGrants?: readonly unknown[];
  readonly lessonSet?: null;
  readonly round: number;
  readonly gateFailures?: 0;
  readonly gateSignatures: readonly never[];
  readonly specSignatures: readonly never[];
  readonly reviewSignatures: readonly never[];
}

/** What a resume does to the spec round, after the changes: nothing, or settle it (or not) and then move to round `to`. */
export type SpecRoundStep =
  | { readonly kind: 'keep' }
  | { readonly kind: 'raise'; readonly settle: 'answered' | null; readonly to: number };

/** What follows a recorded feedback file: a report on a job that keeps going, the `--to` refusal, or a resume. */
export type FeedbackFollowUp =
  | { readonly kind: 'report'; readonly message: string }
  | {
    readonly kind: 'resume';
    readonly changes: ResumeChanges;
    readonly specRound: SpecRoundStep;
    readonly cleared: { readonly blockedReason: null; readonly waitingFor: null };
    readonly to: ResumeStage;
    readonly note: string;
    readonly message: string;
  };

/** The feedback command's decision: a refusal before anything is written, or the file, the mistake and what follows. */
export type FeedbackDecision =
  | Refusal
  | { readonly kind: 'record'; readonly file: JobFileWrite; readonly mistake: MistakeRecord | null; readonly then: FeedbackFollowUp };

/** The facts the feedback command gathers: the words after the job, `--to`, the job folder and the config. */
export interface FeedbackInput {
  readonly text: string;
  readonly to: FlagInput;
  /** The number this feedback is filed under: nextFeedbackNumber of the job folder's files. */
  readonly feedbackNumber: number;
  /** Whether grill-<specRound>.md exists in the job folder. */
  readonly grillFileExists: boolean;
  readonly cfg: Config;
  /** The time a budget grant is stamped with, in ms. */
  readonly now: number;
}

const terminal = (stage: string): boolean => isOneOf(TERMINAL, stage);

/** The number the next feedback file takes: one past the highest `feedback-<n>.md` among `names`, so a gap overwrites nothing. */
export function nextFeedbackNumber(names: readonly string[]): number {
  const numbers = names.flatMap((name) => { const m = /^feedback-(\d+)\.md$/.exec(name); return m?.[1] === undefined ? [] : [Number(m[1])]; });
  return Math.max(0, ...numbers) + 1;
}

/** The stage feedback resumes into when no --to names one: the one before the stage the job was blocked in. */
function defaultResume(prev: string | null | undefined): string | null | undefined {
  return prev === 'approve' || prev === 'review' || prev === 'gate' ? 'build' : prev === 'grill' ? 'spec' : prev;
}

/**
 * Decides what the human's feedback does to a job: refused without text or on a finished job; otherwise it is kept
 * as feedback-<n>.md and, unless the job waits for a pick, charged as a mistake; a job not in needs-human then only
 * reports it, and a blocked one resumes into --to (or the stage before the one it was blocked in). A blocked job with
 * no stage it can resume into is refused before anything is written.
 */
export function decideFeedback(job: CommandJob, input: FeedbackInput): FeedbackDecision {
  const text = input.text.trim();
  if (!text) return { kind: 'refuse', message: 'Usage: feedback <job> "<what the human said>" [--to <stage>]' };
  if (terminal(job.stage)) return { kind: 'refuse', message: `Job ${job.id} is already ${job.stage}.` };
  const n = input.feedbackNumber;
  const name = `feedback-${n}.md`;
  // Where a blocked job resumes is settled before anything is written, so a refused feedback leaves no file (#591).
  const prev = job.prevStage;
  const asked = input.to || defaultResume(prev);
  const to = isOneOf(RESUME_STAGES, asked) ? asked : null;
  if (job.stage === 'needs-human' && to === null) {
    const use = 'Use --to intake, design, spec, acceptance or build.';
    if (input.to) return { kind: 'refuse', message: `Cannot resume into "${asked}". ${use}` };
    return { kind: 'refuse', message: prev ? `Job ${job.id} was stopped in "${prev}", which feedback cannot resume. ${use}` : `Job ${job.id} records no stage to resume into. ${use}` };
  }
  const file = { name, content: `# Human feedback ${n}\n\nGiven while the job was in: ${job.stage}${job.blockedReason ? ` (${job.blockedReason})` : ''}\n\n${text}` };
  // Guidance on a pick waiting to start corrects nothing the factory did, so it is no mistake.
  const mistake: MistakeRecord | null = job.waitingFor === 'pick' ? null : {
    stage: job.stage === 'needs-human' ? job.prevStage : job.stage,
    kind: job.waitingFor === 'answers' ? 'human-answer' : 'human-correction',
    detail: text,
  };
  const record = (then: FeedbackFollowUp): FeedbackDecision => ({ kind: 'record', file, mistake, then });
  if (job.stage !== 'needs-human' || to === null) return record({ kind: 'report', message: `Feedback recorded as ${name}.` });
  const changes: ResumeChanges = {
    // Feedback on a job stopped at its cap resumes it with a fresh cap, so it does not stop again at once.
    ...(job.waitingFor === 'budget' ? { budgetGrants: [...(Array.isArray(job.budgetGrants) ? job.budgetGrants : []), budgetGrant(job, input.cfg, input.now)] } : {}),
    // Back to intake, the job is planned again: its next accept makes a new lesson set (this also repairs a broken one).
    ...(to === 'intake' ? { lessonSet: null } : {}),
    round: to === 'build' && (prev === 'approve' || prev === 'review') ? job.round + 1 : job.round,
    ...(to === 'build' ? { gateFailures: 0 as const } : {}),
    gateSignatures: [],
    specSignatures: [],
    reviewSignatures: [],
  };
  // A human's answer to the spec check's questions settles them; any other feedback that resumes the spec settles nothing.
  const specRound: SpecRoundStep = to === 'spec' && input.grillFileExists
    ? { kind: 'raise', settle: prev === 'grill' && job.waitingFor === 'answers' ? 'answered' : null, to: job.specRound + 1 }
    : { kind: 'keep' };
  return record({
    kind: 'resume', changes, specRound, cleared: { blockedReason: null, waitingFor: null }, to,
    note: `human feedback ${n}`, message: `Feedback recorded as ${name}. Job resumed.`,
  });
}

/** The block command's decision: a refusal, or the job blocked for `reason` with `message` reported. */
export type BlockDecision = Refusal | { readonly kind: 'block'; readonly reason: string; readonly message: string };

/** Decides whether a job can be blocked by hand and for what reason: not a finished job, nor one already blocked. */
export function decideBlock(job: CommandJob, input: { readonly reason: FlagInput }): BlockDecision {
  if (terminal(job.stage) || job.stage === 'needs-human') return { kind: 'refuse', message: `Job ${job.id} is ${job.stage}.` };
  return { kind: 'block', reason: typeof input.reason === 'string' && input.reason ? input.reason : 'Blocked by an agent. See the job files.', message: 'Blocked.' };
}

/** One step of a rejection, done in the order the decision lists them. */
export type RejectStep =
  | { readonly kind: 'transition'; readonly note: string }
  | { readonly kind: 'save' }
  | { readonly kind: 'cleanup-worktree' }
  | { readonly kind: 'close-pull'; readonly number: number | null | undefined }
  | { readonly kind: 'delete-remote-branch'; readonly branch: string }
  | { readonly kind: 'comment'; readonly body: string }
  | { readonly kind: 'remove-label'; readonly issue: TicketId; readonly label: string }
  | { readonly kind: 'report' };

/** The reject command's decision: a refusal, or the steps of the rejection in order. */
export type RejectDecision = Refusal | { readonly kind: 'reject'; readonly steps: readonly RejectStep[] };

/** The facts the reject command gathers beside the job: `--reason`, the hosts, whether the checkout has an origin, the config. */
export interface RejectInput {
  readonly reason: FlagInput;
  readonly codeHostEnabled: boolean;
  /** Whether the checkout has a remote named origin; read only for a job with a pull request. */
  readonly originExists: boolean;
  /** Whether the job's branch was pushed: this checkout has its remote-tracking ref for origin. */
  readonly branchPushed: boolean;
  readonly trackerEnabled: boolean;
  readonly cfg: Config;
}

/**
 * Decides how a job is rejected: refused on a finished job; otherwise the job moves to rejected and is saved before
 * anything on a host is tried (#592), its worktree is cleaned up, its pull request closed on an enabled code host, its
 * remote branch deleted when it was pushed or has a pull request and the checkout an origin, its ticket told, and its
 * label taken off on an enabled tracker. The report says what the host steps could not do (rejectReport).
 */
export function decideReject(job: CommandJob, input: RejectInput): RejectDecision {
  if (terminal(job.stage)) return { kind: 'refuse', message: `Job ${job.id} is already ${job.stage}.` };
  const reason = typeof input.reason === 'string' && input.reason ? input.reason : 'Rejected';
  const { pr, issue } = job;
  const steps: RejectStep[] = [
    { kind: 'transition', note: reason },
    { kind: 'save' },
    { kind: 'cleanup-worktree' },
    ...(pr && input.codeHostEnabled ? [{ kind: 'close-pull', number: pr.number } as const] : []),
    ...((pr && input.originExists) || input.branchPushed ? [{ kind: 'delete-remote-branch', branch: job.branch } as const] : []),
    { kind: 'comment', body: `rejected. ${reason}` },
    ...(issue && input.trackerEnabled ? [{ kind: 'remove-label', issue, label: input.cfg.label } as const] : []),
    { kind: 'report' },
  ];
  return { kind: 'reject', steps };
}

/** What the host steps of a rejection could not do: the pull request left open, the branch left on origin; null for a step that worked or was not tried. */
export interface RejectOutcome {
  readonly closePull: { readonly number: unknown; readonly err: string } | null;
  readonly deleteBranch: { readonly branch: string; readonly err: string } | null;
}

/**
 * What reject reports: the rejection, then a line for each host step that failed, with what to do by hand. A branch
 * the host had already removed (it deletes one when its pull request closes) is no failure. Of git's output only its
 * last line is said.
 */
export function rejectReport(outcome: RejectOutcome): string {
  const lines = ['Rejected.'];
  const { closePull, deleteBranch } = outcome;
  if (closePull) lines.push(`Could not close pull request #${String(closePull.number)}: ${closePull.err || 'the host gave no reason'}. Close it on the host.`);
  if (deleteBranch && !deleteBranch.err.includes('remote ref does not exist')) {
    const why = deleteBranch.err.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? 'git gave no reason';
    lines.push(`Could not delete the branch ${deleteBranch.branch} on origin: ${why}. Delete it with: git push origin --delete ${deleteBranch.branch}`);
  }
  return lines.join('\n');
}
