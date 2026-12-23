// Part of factory/lib/core.mts, split by area: the commands area (#588), what the grill command of the job program
// decides (recording the spec check), and what accepting the spec check's recommended answers does. The command
// reads files and runs git between its steps, so its decisions come in phases: each takes the job as it is then and
// the facts gathered so far, and returns what to read or do next. The command (factory/cli/job/grill.mts) and the
// spec-round helpers (factory/cli/job/spec-rounds.mts) only apply them. Callers import from core.mts.
import { dig, isOneOf, isWhole } from '../values.mts';
import { grillFormatProblems, parseGrill } from '../grill-file.mts';
import { earlierGapAnswers, missingLessonRows, missingSectionsChecked, renderBuilderGaps, restatedSettledItems } from '../grill/index.mts';
import { missingProbesBeyond } from '../context/index.mts';
import { waitingLessonsFor } from '../memory/index.mts';
import { missingBoundaryProbes, unansweredToolProbes } from '../spec/index.mts';
import { detectedSloppy, specCheckRecord } from '../spend/index.mts';
import { afterGrill, waivedNote } from '../routing/index.mts';
import { AUTO_ANSWER_NOTE } from '../history.mts';
import type { Config } from '../config-types.mts';
import type { ParsedGrill } from '../grill-file.mts';
import type { EarlierGrillItems } from '../grill/index.mts';
import type { StallRule } from '../review-loop.mts';
import type { BoundaryProbeCheck } from '../spec/index.mts';
import type { DetectedSloppy } from '../spend/index.mts';
import type { CommandJob, FlagInput, JobFileWrite, Refusal } from './feedback.mts';
import type { SloppyRefusal } from './review.mts';

/** What a spec check can report. */
export type GrillResult = 'clear' | 'revise' | 'ask';

/** What the grill command gathers first: the stage refusal (stageRefusal(job, 'grill')), `--result`, the two files' presence and the job folder. */
export interface GrillStartInput {
  readonly stageRefusal: string | null;
  readonly result: FlagInput;
  /** Whether grill-<specRound>.md exists in the job folder. */
  readonly grillExists: boolean;
  /** Whether spec.md exists in the job folder. */
  readonly specExists: boolean;
  /** The job folder, as the missing-file refusals name it. */
  readonly dir: string;
}

/** The first phase's answer: a refusal, or the spec check file (and spec.md) to read. */
export type GrillStart = Refusal | SloppyRefusal | { readonly kind: 'read'; readonly result: GrillResult; readonly file: string };

/**
 * Decides whether a spec check can be recorded at all: refused when the job is not in grill, `--result` is not clear,
 * revise or ask, the round's grill-<n>.md is missing (sloppy work, recorded), or spec.md is missing; otherwise names
 * the file to read.
 */
export function decideGrillStart(job: CommandJob, input: GrillStartInput): GrillStart {
  if (input.stageRefusal !== null) return { kind: 'refuse', message: input.stageRefusal };
  const result = input.result;
  if (!isOneOf(['clear', 'revise', 'ask'], result)) return { kind: 'refuse', message: '--result must be clear, revise or ask' };
  const file = `grill-${job.specRound}.md`;
  if (!input.grillExists) return { kind: 'refuse-sloppy', found: detectedSloppy('grill', { missing: true, specRound: job.specRound }), message: `${file} is missing from ${input.dir}. The spec check agent must write it.` };
  if (!input.specExists) return { kind: 'refuse', message: `spec.md is missing from ${input.dir}. The spec check has nothing to check.` };
  return { kind: 'read', result, file };
}

/** The job's lessons as lessonsForJob read them: its lesson set or the live memory, or why the set cannot be read. */
export type LessonsRead = { readonly ok: true; readonly lessons: unknown } | { readonly ok: false; readonly problem: string };

/**
 * Decides whether the lessons a spec check is held to can be read: a lesson set that cannot be read refuses with its
 * problem, and lessons that are not a list refuse too.
 */
export function decideGrillLessons(read: LessonsRead): Refusal | { readonly kind: 'lessons'; readonly lessons: readonly unknown[] } {
  if (!read.ok) return { kind: 'refuse', message: read.problem };
  const { lessons } = read;
  if (!Array.isArray(lessons)) return { kind: 'refuse', message: 'factory/memory/lessons.json is not a list of lessons, so the lessons waiting for a check cannot be read.' };
  return { kind: 'lessons', lessons };
}

/** What the file check reads: the result, the file and its text, spec.md, the lessons, the earlier items, the note ids and the config. */
export interface GrillCheckInput {
  readonly result: GrillResult;
  readonly file: string;
  readonly text: string;
  readonly spec: string;
  readonly lessons: readonly unknown[];
  /** earlierFor(job): the earlier spec check items the brief listed. */
  readonly earlier: EarlierGrillItems;
  /** The research notes' ids, null when the note store cannot be read (then any note id counts). */
  readonly noteIds: readonly string[] | null;
  readonly cfg: Config;
}

/**
 * The file check's answer when the file is accepted, applied in this order: spec.md as this round checked it is
 * written as `snapshot`; design.md, when it can be read, is copied (decideGrillDesignCopy); then, unless the result
 * is clear (null), grill-<r>.md and spec-<r>.md of each of the `settled` rounds are read for decideGrillSettled.
 */
export interface GrillChecked {
  readonly kind: 'record';
  readonly grill: ParsedGrill;
  /** The earlier items the file marks not closed (earlierGapAnswers' open). */
  readonly open: readonly string[];
  readonly snapshot: JobFileWrite;
  readonly settled: readonly number[] | null;
}

/** The settled spec rounds below job.specRound whose files a restated item is compared with, each once, in the order job.settledSpecRounds lists them. */
function settledRounds(job: CommandJob): number[] {
  const rounds: number[] = [];
  for (const record of Array.isArray(job.settledSpecRounds) ? job.settledSpecRounds : []) {
    const r = dig(record, 'round');
    if (!isWhole(r) || !Number.isSafeInteger(r) || r < 1 || r >= job.specRound || rounds.includes(r)) continue;
    rounds.push(r);
  }
  return rounds;
}

/**
 * Decides whether the spec check file can be accepted: it is refused (as sloppy work) when it skips a row for a lesson
 * waiting for a check, for an earlier item, for the Sections checked table, or for a Tool probe; when it lists probes
 * beyond what the spec has; or, for revise and ask, when it is not in the format the factory reads. Every problem is
 * listed in one message. An accepted file comes with the snapshots to write and the settled rounds to read.
 */
export function decideGrillCheck(job: CommandJob, input: GrillCheckInput): SloppyRefusal | GrillChecked {
  const { result, file, text, spec, cfg } = input;
  const grill = parseGrill(text);
  const waiting = waitingLessonsFor(job, input.lessons, cfg).map(({ id, text: lessonText }) => ({ id, text: lessonText }));
  const lessonRows = missingLessonRows({ text, file, result, waiting });
  const beyond = missingProbesBeyond({ spec, text, file }, cfg);
  // A clear file's sections are never read; a revise or ask file the factory cannot read goes back to the agent now.
  const format = result === 'clear' ? [] : grillFormatProblems(grill);
  const rewrite = format.length ? [`${file} is not in the format the factory reads (see "Output" in .claude/agents/factory-grill.md). Rewrite it; it has:`, ...format.map((p) => `- ${p}`)] : [];
  // Every earlier item the brief lists needs its row, for clear too, so no round leaves one unanswered.
  const earlierGaps = earlierGapAnswers({ text, file, result, earlier: input.earlier });
  const sectionsChecked = missingSectionsChecked({ text, file });
  // A Tool probes row that says no answer goes to a person, or the file names the note or source that answers it (#508).
  const toolProbes = unansweredToolProbes({ spec, text, file, noteIds: input.noteIds });
  // A waiting lesson, an earlier item and the Sections checked table need their rows for clear too: a clear spec check
  // that skipped one is the recurrence this stops.
  if (beyond.length || lessonRows.length || earlierGaps.problems.length || sectionsChecked.length || toolProbes.length || format.length) {
    const message = [...beyond, ...lessonRows, ...earlierGaps.problems, ...sectionsChecked, ...toolProbes].map((p) => p.message).concat(rewrite).join('\n');
    return { kind: 'refuse-sloppy', found: detectedSloppy('grill', { beyond, lessonRows, earlierGaps: earlierGaps.problems, format, sectionsChecked, toolProbes }), message };
  }
  return {
    kind: 'record', grill, open: earlierGaps.open,
    // The spec as this round checked it: the same text the stall brake hashes, written before any state changes.
    snapshot: { name: `spec-${job.specRound}.md`, content: spec },
    // An item an earlier settled round closed, raised again, is counted for revise and ask only.
    settled: result === 'clear' ? null : settledRounds(job),
  };
}

/**
 * Decides the copy of design.md this round checked, so the next round can tell whether it changed: design-<r>.md with
 * design.md's text (`design` as jobText read it), or null when design.md is missing or cannot be read.
 */
export function decideGrillDesignCopy(job: CommandJob, design: string | false | null): JobFileWrite | null {
  return typeof design === 'string' ? { name: `design-${job.specRound}.md`, content: design } : null;
}

/** What the settled-items count reads: the file's text, spec.md, the open items, and the settled rounds' grill-<r>.md and spec-<r>.md (jobText's values). */
export interface GrillSettledInput {
  readonly text: string;
  readonly spec: string;
  readonly open: readonly string[];
  readonly earlier: Readonly<Record<number, string | false | null>>;
  readonly specs: Readonly<Record<number, string | false | null>>;
}

/**
 * Decides the sloppy work to record for the items of this file that restate one an earlier settled round closed
 * (restatedSettledItems): counted only, so the outcome is what it would be without them. Recorded even when empty.
 */
export function decideGrillSettled(job: CommandJob, input: GrillSettledInput): readonly DetectedSloppy[] {
  const { text, spec, open, earlier, specs } = input;
  return detectedSloppy('settled-items', { hits: restatedSettledItems({ round: job.specRound, text, settled: job.settledSpecRounds, earlier, specs, spec, open }) });
}

/** What the outcome reads: the accepted file, spec.md, the open items, the caller sources and committed paths, `--summary`, the config and the time. */
export interface GrillOutcomeInput {
  readonly result: GrillResult;
  readonly file: string;
  readonly grill: ParsedGrill;
  readonly spec: string;
  readonly open: readonly string[];
  /** callerSources(job): the sources the Boundary probes backstop reads for the Plan's callers. */
  readonly sources: readonly { readonly path: string; readonly text: string }[];
  /** The paths committed in the job's worktree, null without one: a recommendation naming a protected file without its folder still holds. */
  readonly files: readonly string[] | null;
  readonly summary: FlagInput;
  readonly cfg: Config;
  /** The time the spec check record is stamped with, in ms. */
  readonly now: number;
}

/** A spec check that found gaps or questions, charged to the spec stage. */
export interface SpecMistake {
  readonly stage: 'spec';
  readonly kind: 'spec-open-question' | 'spec-gap';
  readonly detail: string;
}

/** Where the spec check sends the job, before the Boundary probes file (if any) is named. */
export type GrillRoute =
  | { readonly kind: 'stall'; readonly rules: readonly StallRule[]; readonly reason: string }
  | { readonly kind: 'auto-answer'; readonly waived: readonly string[] | undefined }
  | { readonly kind: 'builder-gaps' }
  | { readonly kind: 'spec'; readonly specRound: number }
  | { readonly kind: 'stop'; readonly exhausted: boolean; readonly held: readonly string[] }
  | { readonly kind: 'accept' };

/**
 * The outcome's answer, applied in this order: `remove` (builder-gaps.md) is removed if there, the spec check record
 * appended to job.specCheckRounds (null: none), the stall brake's record to job.specSignatures (null: none), the
 * Boundary probes file written with writeProbes (null: none), the mistake recorded (null: none), then the route
 * (decideGrillFollowUp).
 */
export interface GrillRecord {
  readonly remove: 'builder-gaps.md';
  readonly specCheckRounds: readonly unknown[] | null;
  readonly specSignatures: readonly unknown[] | null;
  readonly probes: BoundaryProbeCheck | null;
  readonly mistake: SpecMistake | null;
  readonly route: GrillRoute;
}

/**
 * Decides what an accepted spec check records and where it sends the job (afterGrill): the round's record is kept
 * whatever the outcome; a clear spec whose Boundary probes fail (the backstop for a spec edited after spec-done) gets
 * a probes file; revise and ask are charged to the spec as mistakes; then the stall brake, the factory's own answer,
 * the builder's gaps, another spec round, a stop for a person, or the accepted spec.
 */
export function decideGrillOutcome(job: CommandJob, input: GrillOutcomeInput): GrillRecord {
  const { result, file, grill, spec, open, cfg } = input;
  const probes = missingBoundaryProbes(spec, cfg, input.sources);
  const next = afterGrill(job, result, cfg, grill, probes.problems, input.files, spec, open);
  // What this accepted round raised, kept whatever the outcome: nothing clears it, so stats can count gaps per round.
  const checked = specCheckRecord({ round: job.specRound, result, grill, open, at: new Date(input.now).toISOString() });
  const listed = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
  const route: GrillRoute = next.stall ? { kind: 'stall', rules: next.stall.rules, reason: next.stall.reason }
    : next.autoAnswered ? { kind: 'auto-answer', waived: next.waived }
      : next.builderGaps ? { kind: 'builder-gaps' }
        : next.stage === 'spec' ? { kind: 'spec', specRound: next.specRound ?? job.specRound }
          : next.waitingFor === 'answers' ? { kind: 'stop', exhausted: next.exhausted === true, held: next.held ?? [] }
            : { kind: 'accept' };
  return {
    remove: 'builder-gaps.md',
    specCheckRounds: checked ? [...listed(job.specCheckRounds), checked] : null,
    specSignatures: next.record ? [...listed(job.specSignatures), next.record] : null,
    probes: result === 'clear' && probes.problems.length ? probes : null,
    mistake: result === 'clear' ? null : { stage: 'spec', kind: result === 'ask' ? 'spec-open-question' : 'spec-gap', detail: input.summary === true ? file : input.summary || file },
    route,
  };
}

/** What follows a recorded spec check, in the words the job and the ticket are given. */
export type GrillFollowUp =
  | { readonly kind: 'stall'; readonly sloppy: readonly DetectedSloppy[]; readonly reason: string; readonly waitingFor: 'answers'; readonly message: string }
  | { readonly kind: 'auto-answer'; readonly waived: readonly string[] | undefined }
  | { readonly kind: 'builder-gaps'; readonly file: JobFileWrite; readonly comment: string; readonly headline: string }
  | { readonly kind: 'spec'; readonly specRound: number; readonly note: string; readonly message: string }
  | { readonly kind: 'block'; readonly reason: string; readonly waitingFor: 'answers'; readonly comment: string; readonly message: string }
  | { readonly kind: 'accept'; readonly headline: string };

/** What the follow-up reads: the route, the spec check file, the probes file writeProbes wrote (null: none), and the parsed file. */
export interface GrillFollowUpInput {
  readonly route: GrillRoute;
  readonly file: string;
  readonly probeFile: string | null;
  readonly grill: ParsedGrill;
}

/**
 * Decides what the route does and says: a stall blocks the job for answers (and records the loop as sloppy work); the
 * factory's own answer is applied by acceptRecommendations; the builder's gaps are written for the builder and the
 * spec accepted; another round returns the job to the spec writer; a failing probes file, or questions for a person,
 * block the job for answers; anything else accepts the spec.
 */
export function decideGrillFollowUp(job: CommandJob, input: GrillFollowUpInput): GrillFollowUp {
  const { route, file, probeFile } = input;
  if (route.kind === 'stall') {
    const tail = probeFile ? ` Fix spec.md as ${probeFile} lists, then approve or give feedback.` : ` Answer the questions in ${file}, approve to accept its recommended answers, or give feedback.`;
    return { kind: 'stall', sloppy: detectedSloppy('spec-loop', { rules: route.rules, specRound: job.specRound }), reason: route.reason + tail, waitingFor: 'answers', message: `Spec check found the same problems again: not converging. See ${probeFile || file}.` };
  }
  if (route.kind === 'auto-answer') return route;
  if (route.kind === 'builder-gaps') {
    return {
      kind: 'builder-gaps', file: { name: 'builder-gaps.md', content: renderBuilderGaps(input.grill, job.specRound) },
      comment: 'the spec check found only gaps the builder can close while building, so the job goes on without another spec round. They are in builder-gaps.md in the job folder.',
      headline: 'Spec check found only gaps the builder can close: see builder-gaps.md. No further spec round.',
    };
  }
  const see = probeFile || file;
  if (route.kind === 'spec') return { kind: 'spec', specRound: route.specRound, note: `spec has gaps: see ${see}`, message: `The spec has gaps the spec writer can close. It must address ${see}.` };
  if (probeFile) {
    return {
      kind: 'block', reason: `The spec's Boundary probes still fail after ${job.specRound} attempts. Fix spec.md as ${probeFile} lists, then approve or give feedback.`, waitingFor: 'answers',
      comment: `the spec's Boundary probes section still has problems (lesson L10). See ${probeFile} in the job folder.`, message: `The spec's Boundary probes still fail. See ${probeFile}.`,
    };
  }
  if (route.kind === 'stop') {
    const lead = route.exhausted ? `The spec still has gaps after ${job.specRound} attempts.` : 'The spec has open questions only a person can answer.';
    const why = `\nThe factory did not answer them itself because:\n${route.held.map((h) => `- ${h}`).join('\n')}`;
    return { kind: 'block', reason: `${lead} Answer the questions in ${file}, or approve to accept its recommended answers.`, waitingFor: 'answers', comment: `the spec has open questions for a human. See ${file} in the job folder.${why}`, message: `Spec check found questions for a human.${why}` };
  }
  return { kind: 'accept', headline: 'Spec check passed.' };
}

/** Decides what the ticket and the console are told once the factory accepted the recommended answers as feedback-<n>.md. */
export function decideGrillAutoAnswer(input: { readonly file: string; readonly feedbackNumber: number; readonly waived: readonly string[] | undefined }): { readonly comment: string; readonly message: string } {
  const { file, feedbackNumber: n } = input;
  const note = waivedNote(input.waived, file, `feedback-${n}.md`);
  return {
    comment: `accepted the spec check's recommended answers in ${file} itself; no item needed a human. Plan review and approval still apply.${note.comment}`,
    message: `The factory accepted the spec check's recommended answers (no item needed a human). The spec writer will fold them in from feedback-${n}.md.${note.report}`,
  };
}

/** What accepting the recommended answers reads: who accepted them, the protected-path reasons waived, and the feedback number. */
export interface AcceptRecommendationsInput {
  /** 'human', or anyone else: the factory itself. */
  readonly by: string;
  readonly waived?: readonly string[] | null | undefined;
  /** nextFeedbackNumber of the job folder's files. */
  readonly feedbackNumber: number;
}

/**
 * Accepting the recommended answers, applied in this order: the feedback file written, the round settled as
 * `settle`, job.specRound set, job.specSignatures cleared (null: kept), `cleared` assigned, and the job moved to spec
 * with `note`.
 */
export interface AcceptRecommendations {
  readonly feedback: JobFileWrite;
  readonly settle: 'accepted';
  readonly specRound: number;
  readonly specSignatures: readonly never[] | null;
  readonly cleared: { readonly blockedReason: null; readonly waitingFor: null };
  readonly note: string;
}

/**
 * Decides what accepting the spec check's recommended answers does, by a human or by the factory: the spec writer gets
 * them as feedback-<n>.md (the factory's lists the protected-path reasons it waived), the round is settled, the next
 * spec round begins, and only a person (who has seen the loop) clears the stall brake.
 */
export function decideAcceptRecommendations(job: CommandJob, input: AcceptRecommendationsInput): AcceptRecommendations {
  const n = input.feedbackNumber;
  const human = input.by === 'human';
  const grill = `grill-${job.specRound}.md`;
  return {
    feedback: {
      name: `feedback-${n}.md`,
      content: human
        ? `# Human feedback ${n}\n\nThe human accepted every recommended answer in ${grill}. Write them into the spec as decisions.`
        : `# Factory feedback ${n}\n\nThe factory accepted every recommended answer in ${grill}, because no item needed a human. Write them into the spec as decisions.${waivedNote(input.waived, grill, `feedback-${n}.md`).feedback}`,
    },
    settle: 'accepted',
    specRound: job.specRound + 1,
    specSignatures: human ? [] : null,
    cleared: { blockedReason: null, waitingFor: null },
    note: human ? 'human accepted the recommended answers' : AUTO_ANSWER_NOTE,
  };
}
