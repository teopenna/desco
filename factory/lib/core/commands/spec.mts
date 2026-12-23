// Part of factory/lib/core.mts, split by area: the commands area (#588), what the design-done, spec-done and
// acceptance-done commands of the job program decide, and where an accepted spec goes next. spec-done reads spec.md,
// then the worktree, then writes files, so its decisions come in phases: each takes the job as it is then and the facts
// gathered so far, and returns what to read or do next. The spec rules themselves live in ../spec/; what is decided
// here is the order they run in, which refusal wins and what is recorded. The commands (factory/cli/job/spec.mts) only
// apply them. Callers import from core.mts.
import { dig } from '../values.mts';
import { checkSpecCriteria } from '../grill/index.mts';
import { contextPack, contextPackNote } from '../context/index.mts';
import { detectedSloppy, readSizeEstimate } from '../spend/index.mts';
import {
  exportedNames,
  missingBoundaryProbes,
  missingBudgetBasis,
  missingClosedSpans,
  missingDecisionTables,
  missingDocImpact,
  missingFixtures,
  missingFreshTestNames,
  missingHostileValues,
  missingIoTrace,
  missingKnownGaps,
  missingLensAnswers,
  missingNullSafety,
  missingRiskCriteria,
  missingRootCause,
  missingSelfCheck,
  missingSpecPins,
  missingTestImpact,
  missingTestPlan,
  missingToolProbes,
  specSize,
  specTestPaths,
} from '../spec/index.mts';
import { planReviewAhead } from '../plan-review.mts';
import { planReviewReason } from '../text/index.mts';
import { acceptanceFileProblems } from '../acceptance.mts';
import type { Config } from '../config-types.mts';
import type { PlanCaller, Probe } from '../spec/index.mts';
import type { DetectedSloppy } from '../spend/index.mts';
import type { CommandJob, JobFileWrite, Refusal } from './feedback.mts';
import type { SloppyRefusal } from './review.mts';

/** What design-done and spec-done gather first: the stage refusal (stageRefusal(job, <stage>)), the file's presence and the job folder. */
export interface StageFileInput {
  readonly stageRefusal: string | null;
  /** Whether design.md (design-done) or spec.md (spec-done) exists in the job folder. */
  readonly exists: boolean;
  /** The job folder, as the missing-file refusals name it. */
  readonly dir: string;
}

/** design-done's decision: a refusal, or the job moved to spec with `message` reported. */
export type DesignDoneDecision = Refusal | { readonly kind: 'move'; readonly to: 'spec'; readonly message: string };

/** Decides whether the design is done: refused when the job is not in design or design.md is missing; otherwise the job moves to spec. */
export function decideDesignDone(input: StageFileInput): DesignDoneDecision {
  if (input.stageRefusal !== null) return { kind: 'refuse', message: input.stageRefusal };
  if (!input.exists) return { kind: 'refuse', message: `design.md is missing from ${input.dir}. The design agent must write it.` };
  return { kind: 'move', to: 'spec', message: 'Design written.' };
}

/** spec-done's first phase: a refusal, or spec.md to read. */
export type SpecDoneStart = Refusal | SloppyRefusal | { readonly kind: 'read'; readonly file: 'spec.md' };

/** Decides whether spec-done can read the spec: refused when the job is not in spec, and as sloppy work when spec.md is missing. */
export function decideSpecDoneStart(input: StageFileInput): SpecDoneStart {
  if (input.stageRefusal !== null) return { kind: 'refuse', message: input.stageRefusal };
  if (!input.exists) return { kind: 'refuse-sloppy', found: detectedSloppy('spec-done', { rule: 'spec-missing' }), message: `spec.md is missing from ${input.dir}. The spec agent must write it.` };
  return { kind: 'read', file: 'spec.md' };
}

/**
 * spec-done's second phase when the spec has criteria: what to read before the checks run, in this order: the
 * worktree's tracked sources, the probes.knownGaps document, whether the worktree defines each of `fixtures` (in this
 * order, only with a worktree), core.mts at the job's base, and the test files `testPaths` names (only with a worktree).
 */
export interface SpecDoneGather {
  readonly kind: 'gather';
  /** The fixture names the Fixtures check asks the worktree about, in the order it asks. */
  readonly fixtures: readonly string[];
  /** The test files the spec names (specTestPaths). */
  readonly testPaths: readonly string[];
}

/** Decides whether the spec states acceptance criteria at all (refused as sloppy work when not), and what the checks need read. */
export function decideSpecDoneRead(spec: string): SloppyRefusal | SpecDoneGather {
  const noCriteria = checkSpecCriteria(spec);
  if (noCriteria) return { kind: 'refuse-sloppy', found: detectedSloppy('spec-done', { rule: noCriteria.rule }), message: noCriteria.message };
  // The Fixtures check asks about each name independently of the answers, so a run that answers no lists every name it would ask.
  const fixtures: string[] = [];
  missingFixtures(spec, (name) => { fixtures.push(name); return false; });
  return { kind: 'gather', fixtures, testPaths: specTestPaths(spec) };
}

/** One spec check spec-done runs, as writeProbes prints it: anchors (and the helpers that reached them) or the specs it applies to. */
export interface SpecCheckRow {
  readonly title: string;
  readonly lesson?: string;
  readonly key?: string;
  readonly scope?: string;
  readonly anchors?: readonly string[];
  readonly via?: readonly PlanCaller[];
  readonly problems: readonly Probe[];
}

/**
 * The probes-<specRound>.md file for the checks that stop a spec: one block per check, naming the anchors that fired
 * (and the helper that reached each) or the specs it applies to, its problems, and where its format is described.
 */
export function specProbesFile(job: CommandJob, checks: readonly SpecCheckRow[]): JobFileWrite {
  const round = job.specRound || 1;
  // Only the Boundary probes check fails with no anchor fired: a spec that has the section is always checked.
  // A check without anchors (Self-check, Decision tables, Known gaps, Root cause) says which specs it applies to instead. An anchor the Plan reached through a helper says which.
  const why = (via: readonly PlanCaller[] = []) => (a: string): string => {
    const v = via.find((x) => x.anchor === a);
    return v ? `${a} (uses ${v.calls.join(', ')}, which the Plan names; ${v.path})` : a;
  };
  const fired = ({ anchors, scope, via }: Omit<SpecCheckRow, 'title' | 'problems'>): string => (anchors ? `Anchors that fired: ${anchors.map(why(via)).join(', ') || 'none (the spec has a Boundary probes section, so it is checked)'}.` : `Applies to: ${scope}.`);
  const block = ({ title, problems, ...check }: SpecCheckRow): string => `# ${title}, spec round ${round}: FAIL\n\n${fired(check)}\n\n## Problems\n\n${problems.map((p) => `- ${p.message}`).join('\n')}\n\nThe format is under "${title}" in \`.claude/agents/factory-spec.md\`.\n`;
  return { name: `probes-${round}.md`, content: checks.map(block).join('\n') };
}

/** What the checks read: spec.md, the worktree's tracked files and the caller sources read from them, and the facts SpecDoneGather named. */
export interface SpecDoneChecksInput {
  readonly spec: string;
  /** The paths `git ls-files` lists in the worktree ([] without one). */
  readonly files: readonly string[];
  /** The sources the Plan caller rule reads, as [{ path, text }]. */
  readonly sources: readonly { readonly path: string; readonly text: string }[];
  /** The text of the probes.knownGaps document in the worktree, or null. */
  readonly knownGaps: string | null;
  /** The fixture names the worktree defines, of those SpecDoneGather listed. */
  readonly definedFixtures: readonly string[];
  /** The text of factory/lib/core.mts (or, before #559, core.mjs) at the job's base, or null where there is none. */
  readonly baseCore: string | null;
  /** The named test files that exist in the worktree, as [{ path, text }]. */
  readonly testFiles: readonly { readonly path: string; readonly text: string }[];
  readonly cfg: Config;
}

/** The size estimate recorded on an accepted spec: the spec's own estimate and the spec round it came from. */
export interface SpecEstimate {
  readonly added: number;
  readonly removed: number;
  readonly specRound: number;
}

/** What becomes of context.md: the pack is written, or any stale one is removed and `note` says why there is none. */
export type ContextStep =
  | { readonly kind: 'write'; readonly file: JobFileWrite }
  | { readonly kind: 'remove'; readonly note: string };

/** A spec that fails checks: the probes file is written, then the refusal recorded as sloppy work. */
export interface SpecChecksRefusal {
  readonly kind: 'refuse-probes';
  readonly probes: JobFileWrite;
  readonly found: readonly DetectedSloppy[];
  readonly message: string;
}

/**
 * An accepted spec, applied in this order: job.estimate set to `estimate`, `overBudget` recorded as sloppy work (null:
 * nothing), context.md written or removed, then decideSpecDoneFollowUp with `route` and `sizeLine`.
 */
export interface SpecDoneAccept {
  readonly kind: 'accept';
  readonly estimate: SpecEstimate | null;
  readonly overBudget: readonly DetectedSloppy[] | null;
  readonly context: ContextStep;
  /** 'grill' when the plan (or, without one, the config) sends the spec to the spec check; 'accept' otherwise. */
  readonly route: 'grill' | 'accept';
  readonly sizeLine: string;
}

/**
 * Decides whether the spec passes spec-done's checks, all run and every failure listed in one refusal with its probes
 * file; an accepted spec records its size estimate (refused never), is recorded as sloppy work once when over the size
 * budget, gets a context pack, and goes to the spec check when the plan (or the config) asks for one.
 */
export function decideSpecDoneChecks(job: CommandJob, input: SpecDoneChecksInput): SpecChecksRefusal | SpecDoneAccept {
  const { spec, cfg } = input;
  const size = specSize(spec, cfg);
  const checks: readonly SpecCheckRow[] = [
    { title: 'Boundary probes', lesson: 'L10', ...missingBoundaryProbes(spec, cfg, input.sources) },
    { title: 'I/O trace', lesson: 'L14', ...missingIoTrace(spec, cfg) },
    { title: 'Self-check', lesson: 'L39', scope: 'every spec with acceptance criteria', ...missingSelfCheck(spec) },
    { title: 'Tests that change', lesson: 'L91', ...missingTestImpact(spec, cfg) },
    { title: 'Test plan', lesson: 'L88', scope: 'every spec with acceptance criteria and a ## Test plan section', ...missingTestPlan(spec) },
    { title: 'Never throws', lesson: 'L78', ...missingNullSafety(spec, cfg) },
    { title: 'Hostile values', key: 'hostile-values', scope: 'every spec claiming a function never throws for any value, or falls back when a field read throws, when probes.throwClaims is set', ...missingHostileValues(spec, cfg) },
    { title: 'Docs that change', lesson: 'L51', ...missingDocImpact(spec, cfg) },
    { title: 'Decision tables', lesson: 'L41', scope: 'every spec with acceptance criteria', ...missingDecisionTables(spec) },
    { title: 'Known gaps', lesson: 'L119', scope: 'every spec, when probes.knownGaps names a file with a ## Known gaps heading', ...missingKnownGaps({ spec, design: input.knownGaps }, cfg) },
    { title: 'Root cause', key: 'root-cause', scope: 'bug jobs', ...missingRootCause(spec, job.type) },
    { title: 'Lens questions', key: 'lens-questions', scope: 'jobs that go to the security, privacy or architecture reviewer', ...missingLensAnswers(spec, job.reviewers) },
    { title: 'Budget basis', lesson: 'L3', scope: 'every spec', ...missingBudgetBasis(spec) },
    { title: 'Closed code spans', lesson: 'L37', scope: 'every spec with acceptance criteria', ...missingClosedSpans(spec) },
    { title: 'Fixtures', lesson: 'L104', scope: 'every spec whose criteria or Boundary probes rows cite a fixture by name', ...missingFixtures(spec, (name) => input.definedFixtures.includes(name)) },
    { title: 'Plan risks', key: 'plan-risks', scope: 'every spec whose Plan writes through a temporary or lock file, cuts text into tokens, or adds a stored field', ...missingRiskCriteria(spec) },
    { title: 'Tool probes', lesson: 'L68', scope: 'every spec that claims how a tool in probes.tools treats an input', ...missingToolProbes(spec, cfg) },
    { title: 'Spec pins', key: 'spec-pins', scope: 'every spec with acceptance criteria', ...missingSpecPins(spec, input.baseCore === null ? null : exportedNames(input.baseCore)) },
    { title: 'Fresh test names', lesson: 'L121', scope: 'every spec that names a test file and declares a top-level const', ...missingFreshTestNames(spec, input.testFiles) },
    { title: 'Spec size', key: 'spec-size', scope: 'every spec', problems: size.problems },
  ];
  const failed = checks.filter((c) => c.problems.length);
  if (failed.length) {
    const probes = specProbesFile(job, failed);
    const named = failed.map((c) => (c.lesson ? `the ${c.title} check (lesson ${c.lesson})` : `the ${c.title} check`));
    const listed = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0];
    const detail = failed.map((c) => c.lesson ?? c.key).join(', ');
    const found: DetectedSloppy[] = [{ kind: 'spec-checks-refused', detail }];
    return { kind: 'refuse-probes', probes, found, message: `spec.md does not pass ${listed}. Fix these, listed in ${probes.name}:\n${failed.flatMap((c) => c.problems).map((p) => `- ${p.message}`).join('\n')}` };
  }
  const { estimate, problem } = readSizeEstimate(spec);
  const sizeLine = (estimate ? `Size estimate: +${estimate.added} -${estimate.removed}.` : `No size estimate read: ${problem}.`)
    + (size.over ? `\nspec.md is ${size.bytes} bytes, over the ${size.budget}-byte budget (specSize.budget), recorded as sloppy work. Largest sections: ${size.sections.slice(0, 3).map((s) => `${s.title} ${s.bytes}`).join(', ')}.` : '');
  const pack = contextPack({ spec, files: input.files, sources: input.sources }, cfg);
  return {
    kind: 'accept',
    // Recorded on every accepted spec, never refused on: a later round's estimate replaces the earlier one.
    estimate: estimate ? { ...estimate, specRound: job.specRound } : null,
    // Over budget but under the ceiling: accepted, and recorded once per spec round, so the retro and stats see it (#471).
    overBudget: size.over ? [{ kind: 'spec-over-budget', detail: `${size.bytes} bytes, spec round ${job.specRound}` }] : null,
    context: typeof pack.text === 'string' ? { kind: 'write', file: { name: 'context.md', content: pack.text } } : { kind: 'remove', note: contextPackNote(pack) },
    route: (job.plan ? dig(job.plan, 'specCheck') : cfg.specReview) ? 'grill' : 'accept',
    sizeLine,
  };
}

/** What became of context.md: written, not built (with the note why), or a write that failed with `code` (then removed). */
export type ContextOutcome =
  | { readonly kind: 'written' }
  | { readonly kind: 'not-built'; readonly note: string }
  | { readonly kind: 'write-failed'; readonly code: string };

/** What follows an accepted spec: the spec check, with `message` reported, or specAccepted with `headline` and `sizeLine`. */
export type SpecDoneFollowUp =
  | { readonly kind: 'grill'; readonly to: 'grill'; readonly message: string }
  | { readonly kind: 'accept'; readonly headline: string; readonly sizeLine: string };

/** Decides what spec-done says once the context pack is settled, and whether the spec goes to the spec check or is accepted. */
export function decideSpecDoneFollowUp(input: { readonly route: 'grill' | 'accept'; readonly sizeLine: string; readonly context: ContextOutcome }): SpecDoneFollowUp {
  const { context, sizeLine } = input;
  const note = context.kind === 'written' ? '' : context.kind === 'not-built' ? context.note : ` context.md not written: it could not be written (${context.code}).`;
  if (input.route === 'grill') return { kind: 'grill', to: 'grill', message: `Spec written. It goes to the spec check next.${note}\n${sizeLine}` };
  return { kind: 'accept', headline: 'Spec written.' + note, sizeLine };
}

/** Where an accepted spec goes: a human's plan review (the job blocked, waiting for 'plan'), or on toward the build. */
export type SpecAccepted =
  | { readonly kind: 'plan-review'; readonly reason: string; readonly waitingFor: 'plan'; readonly message: string }
  | { readonly kind: 'build'; readonly message: string };

/**
 * Decides where an accepted spec goes: to a plan review when one is ahead (planReviewAhead), else on toward the build.
 * `sizeLine`, when a non-empty string, is printed on its own line after the headline.
 */
export function decideSpecAccepted(job: CommandJob, input: { readonly headline: string; readonly sizeLine?: string | undefined; readonly cfg: Config }): SpecAccepted {
  const { headline, sizeLine } = input;
  const size = typeof sizeLine === 'string' && sizeLine ? `\n${sizeLine}` : '';
  if (planReviewAhead(job, input.cfg)) return { kind: 'plan-review', reason: planReviewReason(job), waitingFor: 'plan', message: `${headline} Waiting for a human to approve the plan.${size}` };
  return { kind: 'build', message: headline + size };
}

/** Decides the step after an accepted, approved spec: the acceptance tests stage when the plan has it (#488), else the build. */
export function decideToBuild(job: CommandJob): 'acceptance' | 'build' {
  return dig(job.plan, 'acceptance') === true ? 'acceptance' : 'build';
}

/** Decides whether acceptance-done can read the acceptance folder: refused when the job is not in acceptance. */
export function decideAcceptanceDoneStart(input: { readonly stageRefusal: string | null }): Refusal | { readonly kind: 'read' } {
  return input.stageRefusal !== null ? { kind: 'refuse', message: input.stageRefusal } : { kind: 'read' };
}

/** One entry the walk of `<job dir>/acceptance/` found that is not a folder: its path relative to it with forward slashes, and whether it is a regular file. */
export interface AcceptanceEntry {
  readonly path: string;
  readonly kind: 'file' | 'other';
}

/**
 * The acceptance folder as acceptance-done reads it: each regular file's path, sorted; anything else there (a link, a
 * socket) is a problem, in the order the walk found it.
 */
export function acceptanceFolder(entries: readonly AcceptanceEntry[]): { readonly files: readonly string[]; readonly problems: readonly string[] } {
  const files = entries.filter((e) => e.kind === 'file').map((e) => e.path);
  const problems = entries.filter((e) => e.kind === 'other').map((e) => `\`${e.path}\` is not a regular file: write plain files only.`);
  return { files: files.sort(), problems };
}

/** What acceptance-done checks: the folder's files and problems, which of the files the worktree already has, the folder's path and the config. */
export interface AcceptanceDoneInput {
  readonly files: readonly string[];
  readonly problems: readonly string[];
  /** The files that already exist in the job's worktree ([] without one). */
  readonly taken: readonly string[];
  /** The acceptance folder, as the refusal names it. */
  readonly dir: string;
  readonly cfg: Config;
}

/**
 * Decides whether the acceptance tests can be accepted: refused, every problem listed, when the folder holds anything
 * but plain files, a file breaks the acceptance rules, or a file would replace one of the worktree's own; otherwise
 * each file is hashed.
 */
export function decideAcceptanceDone(input: AcceptanceDoneInput): Refusal | { readonly kind: 'hash'; readonly files: readonly string[] } {
  const all = [
    ...input.problems,
    ...acceptanceFileProblems(input.files, input.cfg),
    ...input.taken.map((f) => `\`${f}\` already exists in the worktree: an acceptance test goes in a new file, so the gate never replaces one of the project's own.`),
  ];
  if (all.length) return { kind: 'refuse', message: `The acceptance tests in ${input.dir} cannot be accepted:\n${all.map((p) => `- ${p}`).join('\n')}` };
  return { kind: 'hash', files: input.files };
}

/** The accepted acceptance tests, applied in this order: job.acceptance set, the job moved to `to` with `note`, `message` reported. */
export interface AcceptanceRecord {
  readonly acceptance: { readonly specRound: number; readonly files: readonly string[]; readonly hashes: Readonly<Record<string, string>> };
  readonly to: 'build';
  readonly note: string;
  readonly message: string;
}

/** Decides what accepted acceptance tests record: each file's hash for the gate to compare, and the move to the build. */
export function decideAcceptanceRecord(job: CommandJob, input: { readonly files: readonly string[]; readonly hashes: Readonly<Record<string, string>> }): AcceptanceRecord {
  const { files } = input;
  return {
    acceptance: { specRound: job.specRound, files, hashes: input.hashes },
    to: 'build',
    note: `${files.length} acceptance test file${files.length === 1 ? '' : 's'} written`,
    message: `Acceptance tests written: ${files.join(', ')}.`,
  };
}
