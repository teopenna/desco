// Part of factory/lib/core.mts, split by area: the commands area (#588), what the gate decides about the base it
// merges before its checks and about a failed gate (factory/cli/job/gate-base.mts and gate.mts): whether a moved base
// is merged, what a conflicted merge does (sent back, resolved as text, or regenerated), what a conflict the gate does
// not resolve writes and records, how the attribution check starts, and what one more gate failure does. The policy
// is decideGateBase (host.mts), classifyBaseConflict and decideGateFailure (gate/); these say what follows from their
// answers. Callers import from core.mts.
import { decideGateBase } from '../host.mts';
import { decideGateFailure, failureSignature, needsRegeneration, renderStall, withTrailers } from '../gate/index.mts';
import { detectedSloppy } from '../spend/index.mts';
import { SHA } from '../base.mts';
import { dig, isOneOf, isPlain } from '../values.mts';
import type { Config } from '../config-types.mts';
import type { ConflictClassification, FileRecord, RefusedFile, RenderedFile } from '../gate/index.mts';
import type { DetectedSloppy } from '../spend/index.mts';
import type { CommandJob, JobFileWrite } from './feedback.mts';

/** A job as the base decisions read it: a CommandJob with the ref its branch merges into. */
type BaseJob = CommandJob & { readonly baseRef: string };

/** What the gate reads of the base before its checks (gateBaseFacts): whether the base is in HEAD, a dirty tree, and the commits ahead. */
export interface GateBaseInput {
  readonly baseInHead: boolean;
  readonly dirty: boolean;
  readonly ahead: number;
  readonly merge: null;
}

/**
 * Decides whether the gate merges a moved base first (decideGateBase with no merge tried): never into a dirty tree,
 * a branch with nothing built, or above a commit that fails the attribution check. The merge commit carries this
 * job's gate trailers.
 */
export function decideGateBaseStart(job: BaseJob, input: { readonly facts: GateBaseInput; readonly unattributed: number }): { readonly kind: 'merge'; readonly message: string } | { readonly kind: 'gate' } {
  const d = decideGateBase({ ...input.facts, unattributed: input.unattributed });
  return d.next === 'merge' ? { kind: 'merge', message: withTrailers(`Merge ${job.baseRef} into ${job.branch}`, job.id, 'gate') } : { kind: 'gate' };
}

/** One conflicted path as classifyBaseConflict reads it: its stages' modes, and its text when both sides are readable regular files. */
export interface ConflictFact {
  readonly path: string;
  readonly stages: Record<string, string>;
  readonly text: string | null;
}

/** What a conflicted merge does: back to the builder (with why the gate did not resolve it), resolved as text, or resolved by regenerating the bench. */
export type GateConflict =
  | { readonly kind: 'send-back'; readonly paths: readonly string[]; readonly tried: string }
  | { readonly kind: 'resolve'; readonly paths: readonly string[]; readonly done: { readonly ok: true; readonly writes: readonly { readonly path: string; readonly text: string }[]; readonly stage: readonly string[]; readonly files: readonly FileRecord[] } }
  | { readonly kind: 'regenerate'; readonly paths: readonly string[]; readonly resolution: ConflictClassification }
  | { readonly kind: 'throw'; readonly message: string };

/**
 * Decides what a merge of the base that conflicted does (decideGateBase with the conflict facts and the bench
 * markers merged cleanly): a conflict the gate cannot resolve goes back to the builder, saying why; a mechanical one
 * is resolved, as text (every file is then an import list), or by regenerating the bench files on the merged tree.
 */
export function decideGateConflict(input: { readonly facts: GateBaseInput; readonly conflicted: readonly ConflictFact[]; readonly bench: readonly string[] }): GateConflict {
  const paths = input.conflicted.map((f) => f.path);
  const d = decideGateBase({ ...input.facts, merge: 'conflict', conflicted: input.conflicted, bench: input.bench });
  if (d.next === 'build') return { kind: 'send-back', paths, tried: refusedText(d.refused ?? []) };
  // A merge that conflicts is either sent back (build) or resolved by the gate.
  if (d.next !== 'resolve') return { kind: 'throw', message: `The gate cannot go on from a conflicted merge with "${d.next}".` };
  if (needsRegeneration(d.resolution.files)) return { kind: 'regenerate', paths, resolution: d.resolution };
  // Without a regeneration every file is resolved as text (needsRegeneration).
  const list = d.resolution.files;
  return { kind: 'resolve', paths, done: { ok: true, writes: list.flatMap((f) => (f.how === 'text' ? [{ path: f.path, text: f.text }] : [])), stage: list.map((f) => f.path), files: list } };
}

/** The files the classifier refused, for the gate file: the first ten with their reasons. */
export function refusedText(refused: readonly RefusedFile[]): string {
  if (!refused.length) return 'git listed no conflicted file';
  const shown = refused.slice(0, 10).map((r) => `\`${r.path}\` (${r.reason})`).join('; ');
  return refused.length > 10 ? `${shown}; and ${refused.length - 10} more` : shown;
}

/** Is `f` a resolved file as renderResolvedConflicts takes it? The gate's own resolution (classifyBaseConflict, completeRegeneration) made each one. */
const isRenderedFile = (f: unknown): f is RenderedFile => isPlain(f) && typeof f.path === 'string' && isOneOf(['text', 'regenerate', 'headline'], f.how);

/** The resolved files of a committed resolution, as the gate file and record show them. */
export function renderedFiles(files: readonly unknown[]): RenderedFile[] {
  return files.filter(isRenderedFile);
}

/** What the gate does after undoing a conflicted merge: a person decides when aborting left the tree dirty; otherwise the gate file says what to merge, and the gate fails. */
export type GateBaseConflict =
  | { readonly kind: 'block'; readonly reason: string; readonly message: string }
  | { readonly kind: 'fail'; readonly file: JobFileWrite; readonly note: string; readonly facts: { readonly conflict: { readonly base: string; readonly files: readonly string[] } } };

/** What the gate knows of a conflict it does not resolve: the base tip, the conflicted paths, what aborting the merge left, why it did not resolve it, and git merge's output tail. */
export interface GateBaseConflictInput {
  readonly file: string;
  readonly target: string;
  readonly conflicted: readonly string[];
  readonly left: string;
  readonly tried: string | null;
  readonly outputTail: string;
}

/**
 * Decides what a base conflict the gate does not resolve does once the merge is aborted: never reset someone's
 * worktree, so a dirty one waits for a person; otherwise the gate file names the conflicted paths and git's output,
 * and the gate fails (nobody erred, so no mistake is recorded).
 */
export function decideGateBaseConflict(job: BaseJob, input: GateBaseConflictInput): GateBaseConflict {
  if (input.left) return { kind: 'block', reason: `Merging ${job.baseRef} at the gate failed, and aborting it left the worktree dirty:\n${input.left}`, message: 'Gate merge could not be undone.' };
  const { conflicted, target, tried } = input;
  const short = target.slice(0, 7);
  const files = conflicted.length ? `: ${conflicted.map((p) => `\`${p}\``).join(', ')}` : ' (git named no conflicted file; see its output below)';
  const content = `# Gate, round ${job.round}: FAIL\n\nThe base moved: ${job.baseRef} is at ${short}, which the branch did not contain, and merging it into the branch conflicts. No other check ran.\n\nChecked against ${job.baseRef} at ${short}.\n\n## Must fix\n\n- Merge ${job.baseRef} into the branch and resolve the conflicts${files}. Then commit, so the gate checks the merged result.${tried ? `\n\nThe gate did not resolve it itself: ${tried}.` : ''}\n\n### Output of \`git merge\`\n\n\`\`\`\n${input.outputTail}\n\`\`\``;
  return { kind: 'fail', file: { name: input.file, content }, note: ': the base conflicts', facts: { conflict: { base: target, files: conflicted } } };
}

/** The gate record of a base conflict: the base tip, the head the worktree is at, and no checks. */
export function gateConflictRecord(job: CommandJob, target: string, head: string) {
  return { round: job.round, base: target, head, stats: { files: 0, added: 0, removed: 0 }, none: false, checks: [], skipped: [], conflict: true };
}

/** The fields one more gate failure sets, in this key order. */
export interface GateFailureChanges {
  readonly gateFailures: number;
  readonly gateSignatures: readonly unknown[];
}

/** What one more gate failure does: a stall or the brake waits for a person; otherwise back to the builder. */
export type GateFailed =
  | { readonly kind: 'stall'; readonly changes: GateFailureChanges; readonly sloppy: DetectedSloppy[]; readonly reason: string; readonly message: string }
  | { readonly kind: 'cap'; readonly changes: GateFailureChanges; readonly reason: string; readonly message: string }
  | { readonly kind: 'build'; readonly changes: GateFailureChanges; readonly note: string; readonly message: string };

/**
 * Decides what one more gate failure does (decideGateFailure over its signature, failureSignature of `facts`): the
 * same failure as the last one is a stall, recorded as sloppy work, and a person decides; past the brake a person
 * decides too; otherwise the builder reads `file` and fixes it.
 */
export function decideGateFailed(job: CommandJob & { readonly gateFailures: number }, input: { readonly file: string; readonly note: string; readonly facts: unknown; readonly cfg: Config }): GateFailed {
  const failures = job.gateFailures + 1;
  const { signature, parts } = failureSignature(input.facts);
  const previous: readonly unknown[] = Array.isArray(job.gateSignatures) ? job.gateSignatures : [];
  const d = decideGateFailure({ failures, previous, signature }, input.cfg);
  const changes = { gateFailures: failures, gateSignatures: [...previous, signature] };
  if (d.rule === 'stall') return { kind: 'stall', changes, sloppy: detectedSloppy('gate', d), reason: renderStall(parts, input.file), message: 'Gate FAILED the same way twice: not converging.' };
  if (d.rule === 'cap') return { kind: 'cap', changes, reason: `The gate has failed ${failures} times. See ${input.file}.`, message: 'Gate FAILED too many times.' };
  return { kind: 'build', changes, note: `gate failed (${failures})${input.note}`, message: `Gate FAILED. The builder must read ${input.file} and fix it.` };
}

/** Has the job a record of where its attribution check starts? A job from before the check has none. */
export const recordsAttribution = (job: CommandJob): boolean => job.attribution !== null && typeof job.attribution === 'object' && !Array.isArray(job.attribution);

/** Where the attribution check starts: the exempt head the job recorded, when it is a full sha; null checks every commit past the base. */
export function attributionExemptHead(job: CommandJob): string | null {
  const recorded = dig(job.attribution, 'exemptHead');
  return recordsAttribution(job) && typeof recorded === 'string' && SHA.test(recorded) ? recorded : null;
}

/** Why the attribution check cannot list the job's commits: git's error, its last lines. */
export const attributionListFailed = (errTail: string): string => `Could not list the commits for the attribution check: ${errTail}`;
