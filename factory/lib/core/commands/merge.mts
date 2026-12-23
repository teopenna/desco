// Part of factory/lib/core.mts, split by area: the commands area (#588), what the merge of an approved job decides
// (tryMerge in factory/cli/job/host-merge.mts, which the approve, merge and approve-human commands end in): the host's
// read, the base check and its re-check, the merge itself, a moved head, and the waits on the host. Each step runs git
// or asks the host, and the next decision reads what it found, so the decisions come in phases: each takes the job as
// it is then and the facts gathered so far. The policy itself is decideHostMerge, decideBaseCheck and decideHeadPin
// (host.mts); these only say what follows from their answers. Callers import from core.mts.
import { HOST_NEXT_STEP, decideBaseCheck, decideHostMerge, waitingOnChecks } from '../host.mts';
import { filesRecord } from '../recurrence.mts';
import { withTrailers } from '../gate/index.mts';
import { dig } from '../values.mts';
import type { Config } from '../config-types.mts';
import type { BaseCheckDecision, BaseCheckFacts, HeadPinDecision, HostPending } from '../host.mts';
import type { RepoSize } from '../spend/index.mts';
import type { Job } from '../types.mts';
import type { CommandJob, JobFileWrite } from './feedback.mts';
import type { HeadMove, HostCheckRecord } from './review.mts';

/** A job as the merge decisions read it: a CommandJob with the base branch it merges into and that branch's ref. */
export type MergeCommandJob = CommandJob & { readonly base: string; readonly baseRef: string };

/** Why the host will not merge yet: a decideHostMerge wait, or one the merge makes after the host's merge call. */
export interface HostHold {
  readonly rule: string;
  readonly reason: string;
  readonly nextStep: string;
  readonly blockers?: readonly string[];
}

/** What the host decisions read: the host's view (hostFacts), the wait facts (waitFacts), whether the code host is on, and the config. */
export interface MergeHostInput {
  readonly view: unknown;
  readonly wait: unknown;
  readonly codeHostEnabled: boolean;
  readonly cfg: Config;
}

/** A base check outcome that moves the job like a moved head: re-gate, or wait for a person. */
export type BaseMove = Extract<BaseCheckDecision, { readonly next: 'gate' | 'human' }>;

const short = (sha: unknown): string => String(sha).slice(0, 7);
const hosted = (job: CommandJob, codeHostEnabled: boolean): boolean => Boolean(job.pr && codeHostEnabled);

/**
 * Decides what the host's first read does before the base check, for a job with a pull request on an enabled code
 * host: a merge the host has made is recorded, a head the host shows moved has the remote head pinned, and anything
 * else goes on to the base check (a wait is decided again after it).
 */
export function decideMergeHostFirst(job: CommandJob, input: MergeHostInput): { readonly kind: 'record-merged' | 'pin-remote' | 'base-check' } {
  if (!hosted(job, input.codeHostEnabled)) return { kind: 'base-check' };
  const h = decideHostMerge(input.view, job.lastGate?.head, 'merge', input.wait, input.cfg);
  if (h.next === 'merge' && h.merged) return { kind: 'record-merged' };
  return { kind: h.next === 'head-moved' ? 'pin-remote' : 'base-check' };
}

/** Decides what the remote head pinned after the host showed another head does: a move is acted on; a merge goes on as before. */
export function decideMovedHead(pin: HeadPinDecision): { readonly kind: 'move-head'; readonly decision: HeadMove } | { readonly kind: 'go-on' } {
  return pin.next !== 'merge' ? { kind: 'move-head', decision: pin } : { kind: 'go-on' };
}

/** Decides from git merge-base --is-ancestor's exit code whether the base is in the branch head; any code but 0 and 1 is an error that blocks the merge. */
export function decideBaseContained(result: { readonly code: number | null; readonly err: string }): { readonly kind: 'read'; readonly baseInHead: boolean } | { readonly kind: 'throw'; readonly message: string } {
  if (result.code !== 0 && result.code !== 1) return { kind: 'throw', message: `git merge-base failed: ${result.err}` };
  return { kind: 'read', baseInHead: result.code === 0 };
}

/** The base check sends the job back to the builder: the fields to assign, in this key order, then the move to build. */
export interface MergeBaseBuild {
  readonly kind: 'build';
  readonly changes: {
    readonly reopened: { readonly round: number; readonly rule: string; readonly reviewedHead: unknown; readonly base: string };
    readonly round: number;
    readonly baseRounds?: number;
    readonly blockedReason: null;
    readonly waitingFor: null;
  };
  readonly note: string;
  readonly comment: string;
  readonly message: string;
}

/** What the base check facts read: the facts (merge and checks null), the base's tip, and the config. */
export interface MergeBaseInput {
  readonly facts: BaseCheckFacts;
  readonly target: string;
  readonly cfg: Config;
}

/** The first base check's answer: re-check a moved base, a step that follows from decideBaseCheck, or merge as it is. */
export type MergeBaseStep =
  | { readonly kind: 'recheck'; readonly mergeMessage: string }
  | { readonly kind: 'throw'; readonly message: string }
  | MergeBaseBuild
  | { readonly kind: 'move-head'; readonly decision: BaseMove }
  | { readonly kind: 'merge' };

/** The rebuild a base-conflict or base-checks round needs, from decideBaseCheck's answer. */
function baseBuild(job: CommandJob, d: Extract<BaseCheckDecision, { readonly next: 'build' }>, facts: BaseCheckFacts, target: string): MergeBaseBuild {
  const file = `base-${job.round}.md`;
  return {
    kind: 'build',
    // Why the next round exists, and the head every reviewer passed: the gate reads both to pick its panel.
    changes: { reopened: { round: d.round, rule: d.rule, reviewedHead: facts.gatedHead, base: target }, round: d.round, ...('baseRounds' in d ? { baseRounds: d.baseRounds } : {}), blockedReason: null, waitingFor: null },
    note: `base moved: see ${file}`,
    comment: `the base branch moved and the combination did not pass. Back to the builder: see ${file}.`,
    message: `Base check FAILED. The builder must read ${file} and fix it.`,
  };
}

/**
 * Decides what the base check (decideBaseCheck on the facts as gathered) does before a merge: a moved base is merged
 * into the branch and re-checked, a failed one goes back to the builder, a moved head or a check that cannot be made
 * moves the job like a moved head, and an unchanged base merges.
 */
export function decideMergeBase(job: MergeCommandJob, input: MergeBaseInput): MergeBaseStep {
  const d = decideBaseCheck(input.facts, job, input.cfg);
  if (d.next === 'recheck') return { kind: 'recheck', mergeMessage: withTrailers(`Merge ${job.baseRef} into ${job.branch}`, job.id, 'approve') };
  // A skipped check is only found by a re-check; without one there is no record to hold.
  if ('rule' in d && d.rule === 'base-new-skip') return { kind: 'throw', message: 'The base check skipped a new check without running the gate.' };
  if (d.next === 'build') return baseBuild(job, d, input.facts, input.target);
  if (d.next === 'gate' || d.next === 'human') return { kind: 'move-head', decision: d };
  return { kind: 'merge' };
}

/** What merging the base into the branch did: whether git merged it, the last lines of its output, and the base's tip. */
export interface RecheckMergeInput {
  readonly merged: boolean;
  /** tail(`${out}\n${err}`.trim()) of git merge. */
  readonly outputTail: string;
  readonly target: string;
}

/** The base merged cleanly and the whole gate runs on the result, or it conflicted and the base check file says so. */
export type RecheckMerge =
  | { readonly kind: 'gate'; readonly file: string; readonly title: string; readonly intro: string; readonly base: string }
  | { readonly kind: 'conflict'; readonly file: JobFileWrite };

/** Decides what follows merging a moved base into the branch: the gate on the result, or (once git's merge is aborted) the failed base check file. */
export function decideRecheckMerge(job: MergeCommandJob, input: RecheckMergeInput): RecheckMerge {
  const file = `base-${job.round}.md`;
  const { target } = input;
  const moved = `The base branch moved: ${job.baseRef} is at ${target.slice(0, 7)}, which the gated branch did not contain.`;
  if (input.merged) return { kind: 'gate', file, title: 'Base check', intro: `${moved} The factory merged it into the branch and ran the whole gate again.\n\n`, base: target };
  return {
    kind: 'conflict',
    file: { name: file, content: `# Base check, round ${job.round}: FAIL\n\n${moved} Merging it into the branch failed.\n\nChecked against ${job.baseRef} at ${target.slice(0, 7)}.\n\n## Must fix\n\n- Merge ${job.baseRef} into the branch and resolve the conflicts, then make the gate pass on the result.\n\n### Output of \`git merge\`\n\n\`\`\`\n${input.outputTail}\n\`\`\`` },
  };
}

/** What the second base check reads: the first facts, the base's tip, the merged head, whether git merged, the gate run (null: none), and the config. */
export interface MergeRecheckedInput {
  readonly facts: BaseCheckFacts;
  readonly target: string;
  readonly head: string;
  readonly merged: boolean;
  readonly run: { readonly pass: boolean; readonly skipped: unknown } | null;
  readonly cfg: Config;
}

/** The base check after a re-check: hold a newly skipped check for a person, rebuild, move the job, or merge (keeping the re-run record when there is one). */
export type MergeRechecked =
  | { readonly kind: 'hold-new-skip'; readonly reason: string; readonly note: string }
  | MergeBaseBuild
  | { readonly kind: 'move-head'; readonly decision: BaseMove }
  | { readonly kind: 'merge-rechecked'; readonly note: string }
  | { readonly kind: 'merge' };

/**
 * Decides what the re-checked base does (decideBaseCheck again, with the merge and the gate's answer filled in): a
 * check the re-run skipped that the approved record did not waits for a person, a conflict or a failed gate goes back
 * to the builder or to a person, and a clean, passing merge keeps the re-run record and merges.
 */
export function decideMergeRechecked(job: MergeCommandJob, input: MergeRecheckedInput): MergeRechecked {
  const { run, target } = input;
  const after = { ...input.facts, head: input.head, merge: input.merged ? 'clean' : 'conflict', checks: run && (run.pass ? 'pass' : 'fail'), skipped: run ? run.skipped : undefined };
  const d = decideBaseCheck(after, job, input.cfg);
  const note = `base moved: merged ${target.slice(0, 7)} and re-checked`;
  if ('rule' in d && d.rule === 'base-new-skip') return { kind: 'hold-new-skip', reason: d.reason, note };
  if (d.next === 'build') return baseBuild(job, d, input.facts, target);
  if (d.next === 'gate' || d.next === 'human') return { kind: 'move-head', decision: d };
  return run ? { kind: 'merge-rechecked', note } : { kind: 'merge' };
}

/** How a newly skipped check waits for a person: the reason (with a failed push added, never put in its place), then prevStage. */
export interface NewSkipHold {
  readonly reason: string;
  readonly waitingFor: 'approval';
  readonly prevStage: 'approve';
  readonly message: string;
}

/** Decides how the job waits once a re-check skipped a new check: the reason names the base check file, and a pull request that could not be updated (`pushed`, '' when it was). */
export function decideNewSkipHold(job: CommandJob, input: { readonly reason: string; readonly pushed: string }): NewSkipHold {
  return {
    reason: `${input.reason} See base-${job.round}.md.${input.pushed ? ` The pull request could not be updated: ${input.pushed}.` : ''}`,
    waitingFor: 'approval',
    prevStage: 'approve',
    message: 'The base check skipped a new check: a human must approve the merge.',
  };
}

/** The host's answer once the base check passed: pin a moved head, wait for the host or its checks, or merge. */
export type MergeHostStep =
  | { readonly kind: 'pin-remote' }
  | { readonly kind: 'wait'; readonly hold: HostHold }
  | { readonly kind: 'pending'; readonly pending: HostPending }
  | { readonly kind: 'merge' };

/**
 * Decides what the host's view does once the base check passed (the first read, or a fresh one after a re-check
 * pushed the branch): a host that shows another head has the remote head pinned, a host that will refuse waits, and
 * running checks wait in approve. A job with no pull request on an enabled host merges locally.
 */
export function decideMergeHost(job: CommandJob, input: MergeHostInput): MergeHostStep {
  if (!hosted(job, input.codeHostEnabled)) return { kind: 'merge' };
  const h = decideHostMerge(input.view, job.lastGate?.head, 'merge', input.wait, input.cfg);
  if (h.next === 'head-moved') return { kind: 'pin-remote' };
  if (h.next === 'wait') return { kind: 'wait', hold: h };
  if (h.next === 'pending') return { kind: 'pending', pending: h };
  return { kind: 'merge' };
}

/** How the merge is made: refused with no reviewed commit, through the host for a pull request, or by git locally. */
export type DoMergeStart =
  | { readonly kind: 'throw'; readonly message: string }
  | { readonly kind: 'host'; readonly pinned: string; readonly number: number | null | undefined }
  | { readonly kind: 'local'; readonly pinned: string };

/** Decides how the pinned head (job.lastGate.head) is merged: through the host for a job with a pull request on an enabled code host, else by git. */
export function decideDoMerge(job: CommandJob, input: { readonly codeHostEnabled: boolean }): DoMergeStart {
  const pinned = job.lastGate?.head;
  if (!pinned) return { kind: 'throw', message: 'No reviewed commit is recorded, so nothing can be merged.' };
  const { pr } = job;
  return pr && input.codeHostEnabled ? { kind: 'host', pinned, number: pr.number } : { kind: 'local', pinned };
}

/** What the host merge decision reads: whether the host's merge call succeeded, the last lines of its error, and a fresh host read. */
export interface HostMergedInput extends MergeHostInput {
  readonly ok: boolean;
  /** tail(err, 20) of the host's refusal; '' when it merged. */
  readonly errTail: string;
  readonly pinned: string;
}

/** After the host's merge call: record the merge, wait (queued, refused or held), wait for checks, or pin a moved head (waiting as `otherwise` if it did not move). */
export type HostMerged =
  | { readonly kind: 'record-merged' }
  | { readonly kind: 'wait'; readonly hold: HostHold }
  | { readonly kind: 'pending'; readonly pending: HostPending }
  | { readonly kind: 'pin-remote'; readonly otherwise: HostHold };

/**
 * Decides what the host's merge call did, from a fresh read of the host: an accepted call is recorded only once the
 * host shows it merged (else it is queued); a refused one is explained by running checks, a moved head or a host rule,
 * and otherwise by the host's own words.
 */
export function decideHostMerged(job: CommandJob, input: HostMergedInput): HostMerged {
  const h = decideHostMerge(input.view, input.pinned, 'merge', input.wait, input.cfg);
  if (input.ok) {
    if (h.next === 'merge' && h.merged) return { kind: 'record-merged' };
    return { kind: 'wait', hold: { rule: 'host-queued', reason: `The host queued the merge (state ${String(dig(input.view, 'state') ?? 'unknown')}); it has not merged yet.`, nextStep: HOST_NEXT_STEP['host-queued'] } };
  }
  if (h.next === 'pending') return { kind: 'pending', pending: h };
  const refused: HostHold = { rule: 'host-refused', reason: input.errTail, nextStep: HOST_NEXT_STEP['host-refused'] };
  if (h.next === 'head-moved') return { kind: 'pin-remote', otherwise: refused };
  return { kind: 'wait', hold: h.next === 'wait' ? h : refused };
}

/** Decides whether git merges locally: only from the main checkout on the job's base branch, with the merge commit's message. */
export function decideLocalMerge(job: MergeCommandJob, input: { readonly current: string; readonly body: string }): { readonly kind: 'throw'; readonly message: string } | { readonly kind: 'merge'; readonly message: string } {
  if (input.current !== job.base) return { kind: 'throw', message: `The main checkout is on "${input.current}", not "${job.base}". Switch to ${job.base} and retry.` };
  return { kind: 'merge', message: `Merge ${job.branch}: ${job.title}\n\n${input.body}` };
}

/** Decides what a local git merge's result does: a merge is recorded; a failure is aborted and thrown with git's words. */
export function decideLocalMerged(result: { readonly ok: boolean; readonly out: string; readonly err: string }): { readonly kind: 'record-merged' } | { readonly kind: 'abort'; readonly message: string } {
  return result.ok ? { kind: 'record-merged' } : { kind: 'abort', message: `git merge failed: ${result.err || result.out}` };
}

/** The repoSize record of a merged job, as job.repoSize holds it. */
export type RepoSizeRecord = NonNullable<Job['repoSize']>;

/**
 * A merge to record, applied in this order: the tree's size (null: none recorded), the worktree cleaned up, the
 * remote branch deleted (null: not), who merged, the files it changed (filesRecord), the move to merged, the comment.
 */
export interface MergedRecord {
  readonly repoSize: RepoSizeRecord | null;
  readonly deleteBranch: string | null;
  readonly mergedBy: string;
  readonly files: { readonly filesChanged: number; readonly changedPaths: readonly string[] };
  readonly note: string;
  readonly comment: string;
  readonly message: string;
}

/** What recording a merge reads: who merged, the files it changed, the size of the gated head's tree (null: unread), the code host, and the time. */
export interface MergedRecordInput {
  readonly by: string;
  readonly files: readonly string[];
  readonly size: RepoSize | null;
  readonly codeHostEnabled: boolean;
  readonly now: number;
}

/** Decides how a merge the host or git has made is recorded: the size of the merged tree when it was read, the remote branch deleted for a pull request on an enabled host, and the first 300 changed paths. */
export function decideRecordMerged(job: CommandJob, input: MergedRecordInput): MergedRecord {
  const head = job.lastGate?.head;
  const { by, size } = input;
  return {
    repoSize: size && head ? { commit: head, ...size, at: new Date(input.now).toISOString() } : null,
    deleteBranch: hosted(job, input.codeHostEnabled) ? job.branch : null,
    mergedBy: by,
    files: filesRecord(input.files),
    note: `merged by ${by}`,
    comment: `merged (${by === 'human' ? 'approved by a human' : 'auto-merged by the factory'}).`,
    message: `Merged (${by}).`,
  };
}

/** A wait on the host: the host check to record, then the job blocked waiting for the host, with prevStage 'approve' so approve-human retries. */
export interface HostHoldRecord {
  readonly hostCheck: HostCheckRecord;
  readonly reason: string;
  readonly waitingFor: 'host';
  readonly prevStage: 'approve';
  readonly message: string;
}

/** Decides how the job waits when the host will not merge yet: in 'host', so approve-human retries the merge once the host condition changes. */
export function decideHostHold(job: CommandJob, input: { readonly hold: HostHold; readonly now: number }): HostHoldRecord {
  const h = input.hold;
  const nextStep = h.nextStep.replace('<id>', job.id);
  return {
    hostCheck: { at: new Date(input.now).toISOString(), when: 'merge', next: 'wait', rule: h.rule, reason: h.reason, nextStep, blockers: h.blockers ? [...h.blockers] : [], note: null },
    reason: `${h.reason} Next: ${nextStep}`,
    waitingFor: 'host',
    prevStage: 'approve',
    message: `The host will not merge it yet (${h.rule}).`,
  };
}

/**
 * A wait in approve for the host's checks, applied in this order: on a first entry the move to approve and the
 * checksWait record, then the fields cleared, the host check, and on a first entry the comment.
 */
export type ChecksWait = {
  readonly cleared: { readonly waitingFor: 'checks'; readonly blockedReason: null };
  readonly hostCheck: HostCheckRecord;
  readonly message: string;
} & (
  | { readonly first: true; readonly note: string; readonly checksWait: { readonly by: string; readonly since: string }; readonly comment: string }
  | { readonly first: false }
);

/**
 * Decides how an approved merge waits for the host's running checks: in approve, where `merge <id>` merges once they
 * pass. A first entry records who approved and when the wait began; a re-entry keeps both, so the deadline holds.
 */
export function decideChecksWait(job: CommandJob, input: { readonly by: string; readonly pending: HostPending; readonly cfg: Config; readonly now: number }): ChecksWait {
  const { by, pending: h } = input;
  const at = new Date(input.now).toISOString();
  const checks = h.blockers.join(', ');
  const rest: Pick<ChecksWait, 'cleared' | 'hostCheck' | 'message'> = {
    cleared: { waitingFor: 'checks', blockedReason: null },
    hostCheck: { at, when: 'merge', next: 'pending', rule: h.rule, reason: h.reason, nextStep: h.nextStep.replace('<id>', job.id), blockers: [...h.blockers], note: null },
    message: `Waiting for the host's checks (${checks}).`,
  };
  if (waitingOnChecks(job)) return { ...rest, first: false };
  return {
    ...rest,
    first: true,
    note: "approved; waiting for the host's checks",
    checksWait: { by, since: at },
    comment: `the merge is approved (by ${by === 'human' ? 'a human' : 'the factory'}); waiting for the host's checks (${checks}), up to ${input.cfg.hostWaitMinutes} minutes.`,
  };
}

/** How a moved head is acted on: re-gate it, or block the job for a person; then prevStage (null: left as it is) and the message, unless the re-gate returned its own. */
export interface MoveHeadPlan {
  readonly step: { readonly kind: 'regate'; readonly decision: Extract<HeadPinDecision, { readonly next: 'gate' }> } | { readonly kind: 'block'; readonly reason: string; readonly waitingFor: 'approval' };
  readonly prevStage: 'approve' | null;
  readonly message: string;
}

/** Decides how a head-pin or base check outcome other than merge is acted on. Only a wait inside a merge keeps prevStage 'approve', so approve-human retries it; on the verdict path the job never reached approve. */
export function decideMoveHead(d: BaseMove, input: { readonly inMerge: boolean; readonly prefix: string }): MoveHeadPlan {
  return {
    step: d.next === 'gate' ? { kind: 'regate', decision: d } : { kind: 'block', reason: `${input.prefix}${d.reason}`, waitingFor: 'approval' },
    prevStage: input.inMerge ? 'approve' : null,
    message: 'The branch moved after review, and a person must decide.',
  };
}

/** Decides how a failed re-gate (its error's message) blocks the job for a person. */
export function decideReGateFailed(message: unknown): { readonly reason: string; readonly waitingFor: 'approval' } {
  return { reason: `Re-gate failed: ${message ? String(message) : 'the gate gave no reason.'} Send it back with feedback, or reject it.`, waitingFor: 'approval' };
}

/** Decides whether the worktree can be fast-forwarded to a moved head: not with uncommitted changes (`dirty`, git status's output). */
export function decideReGateStart(input: { readonly dirty: string }): { readonly kind: 'fail'; readonly detail: string } | { readonly kind: 'fast-forward' } {
  return input.dirty ? { kind: 'fail', detail: `uncommitted changes:\n${input.dirty}` } : { kind: 'fast-forward' };
}

/** Decides whether the re-gate goes on after the fast-forward (`failureTail`: tail(error, 20), null when it worked), and names the build note it carries forward. */
export function decideReGateForward(job: CommandJob, d: Extract<HeadPinDecision, { readonly next: 'gate' }>, input: { readonly failureTail: string | null }): { readonly kind: 'throw'; readonly message: string } | { readonly kind: 'read-note'; readonly file: string } {
  if (input.failureTail !== null) return { kind: 'throw', message: `Could not fast-forward the worktree to ${short(d.sha)}: ${input.failureTail}` };
  return { kind: 'read-note', file: `build-${job.round}.md` };
}

/** A re-gate, applied in this order: the two files, the fields to assign (in this key order), hostCheck removed, the move to gate, the comment. */
export interface ReGate {
  readonly files: readonly [JobFileWrite, JobFileWrite];
  readonly changes: {
    readonly reopened: { readonly round: number; readonly rule: 'head-moved'; readonly reviewedHead: unknown };
    readonly round: number;
    readonly blockedReason: null;
    readonly waitingFor: null;
    readonly attribution: { readonly exemptHead: string };
  };
  readonly note: string;
  readonly comment: string;
  readonly message: string;
}

/**
 * Decides how a branch that moved after review and descends from the reviewed head is gated as a new round: the last
 * build note (`note`, null when there is none) is carried forward with both heads, and a merge note says why.
 */
export function decideReGate(job: CommandJob, d: Extract<HeadPinDecision, { readonly next: 'gate' }>, input: { readonly note: string | null }): ReGate {
  const [reviewed, from] = [job.lastGate?.head, job.round];
  const shas = `Reviewed head: ${reviewed}.\nNew head: ${d.sha}.`;
  return {
    files: [
      { name: `build-${d.round}.md`, content: `${input.note === null ? `# Build, round ${d.round}` : input.note.trimEnd()}\n\n## Carried forward\n\nCopied by the factory from round ${from}: nobody rebuilt, the branch moved after review. Every citation is checked again against the new head.\n\n${shas}` },
      { name: `merge-${from}.md`, content: `# Merge, round ${from}: re-gate\n\n${d.reason}\n\n${shas}` },
    ],
    changes: { reopened: { round: d.round, rule: 'head-moved', reviewedHead: reviewed }, round: d.round, blockedReason: null, waitingFor: null, attribution: { exemptHead: d.sha } },
    note: `head moved: ${short(reviewed)} → ${short(d.sha)}, re-gating`,
    comment: `the branch moved after review (${short(reviewed)} → ${short(d.sha)}). Round ${d.round} goes through the gate and the full review again.`,
    message: `The branch moved after review. Round ${d.round} goes through the gate again.`,
  };
}

/** Decides how a merge that threw (`detail`: the error's stderr or message, trimmed) blocks the job: for approval, with prevStage 'approve' so approve-human retries it. */
export function decideMergeFailed(input: { readonly detail: string }): { readonly reason: string; readonly waitingFor: 'approval'; readonly prevStage: 'approve'; readonly message: string } {
  return { reason: `Merge failed: ${input.detail}`, waitingFor: 'approval', prevStage: 'approve', message: 'Merge failed.' };
}
