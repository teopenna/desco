// Part of factory/lib/core.mts: the routing area (#576), whose public names routing/index.mts lists.
// Where a spec check sends the job: the next stage, the stall brake's record, and the waived protected-path reasons.
// Callers import from core.mts, not from here.
import { sha256 } from '../base.mts';
import { DEFAULT_CONFIG } from '../config/index.mts';
import { autoAnswerHeld } from '../grill/index.mts';
import { filled, isPlain } from '../values.mts';
import { decideLoopStall, renderLoopStall } from '../review-loop.mts';
import { planReviewAhead } from '../plan-review.mts';
import { specSubstance } from './spec-substance.mts';
import type { Config } from '../config-types.mts';
import type { ParsedGrill } from '../grill-file.mts';
import type { StallRule } from '../review-loop.mts';
import type { Probe } from '../spec/index.mts';
import type { Job } from '../types.mts';

const BEFORE_CODE = 'because a human reviews the plan before the job builds';

/** What the factory says about the protected-path reasons it waived: on the public issue, on the console, and in the feedback file. */
export interface WaivedNote {
  comment: string;
  report: string;
  feedback: string;
}

/**
 * What the factory says about the protected-path reasons it did not hold for (afterGrill's `waived`): `comment` (public
 * issue) gives only their count, since a reason quotes grill text that can hold a local path; `report` (console) and
 * `feedback` (the local feedback file the spec writer folds into the spec) list them. All empty when nothing was waived.
 */
export function waivedNote(waived: readonly string[] | null | undefined, grillFile: unknown, feedbackFile: unknown): WaivedNote {
  if (!waived?.length) return { comment: '', report: '', feedback: '' };
  const list = waived.map((h) => `- ${h}`).join('\n');
  return {
    comment: `\n${waived.length} protected-path reason(s) were not held, ${BEFORE_CODE}. They are listed in ${grillFile} and ${feedbackFile}.`,
    report: `\nNot held for these, ${BEFORE_CODE}:\n${list}`,
    feedback: `\n\nThese recommendations name protected paths. The factory did not hold for them, ${BEFORE_CODE}:\n${list}`
      + '\n\nName each change to these paths in the spec\'s "Decisions that are hard to reverse" table.',
  };
}

/** One failed spec round as the stall brake records it (review-loop.mts): no prose in it. */
export interface SpecRecord {
  round: number;
  checked: string | null;
  substance: string | null;
  failure: string;
  repeated: string[];
}

/** Where a spec check sends the job, and what the factory records and says about it. */
export interface GrillOutcome {
  stage: 'build' | 'spec' | 'needs-human';
  waitingFor?: 'plan' | 'answers';
  specRound?: number;
  stall?: { rules: StallRule[]; reason: string };
  builderGaps?: true;
  exhausted?: true;
  held?: string[];
  autoAnswered?: true;
  waived?: string[];
  record?: SpecRecord;
}

/**
 * The spec critic has reported. `clear` moves on, `revise` sends the gaps back to the spec
 * writer (a limited number of times), `ask` stops for answers only a human can give.
 * With `grill` (parseGrill's result), the factory accepts the recommended answers itself
 * instead of stopping, when no item needs a human; otherwise `held` says why it did not. While a plan review is
 * ahead, an auto-answer lists in `waived` (only when non-empty) the protected-path reasons it did not hold for.
 * `probes` (missingBoundaryProbes' problems) turns a `clear` into a gap: the spec's Boundary probes do not pass.
 * `open` (earlierGapAnswers' open) is the earlier items still not closed: the record's `repeated`.
 * The record's substance is specSubstance(spec).
 */
export function afterGrill(job: Job, result: unknown, cfg: Config = DEFAULT_CONFIG, grill: Partial<ParsedGrill> | null = null, probes: readonly Probe[] | null = [], files: readonly string[] | null = null, spec: unknown = null, open: unknown = []): GrillOutcome {
  const failed = result === 'clear' && probes && probes.length > 0 ? probes : null;
  if (result === 'clear' && !failed) return planReviewAhead(job, cfg) ? { stage: 'needs-human', waitingFor: 'plan' } : { stage: 'build' };
  const round = job.specRound || 1;
  const listed: readonly unknown[] = result !== 'clear' && Array.isArray(open) ? open : [];
  const repeated = listed.filter(filled);
  const record: SpecRecord = { round, checked: specHash(spec), substance: specSubstance(spec), failure: probeHash(probes), repeated };
  // The stall brake comes before every other stop, so a round that repeats the last one is never auto-answered.
  const signatures = job.specSignatures;
  const { stall, rules } = decideLoopStall(signatures, record);
  if (stall) return { stage: 'needs-human', waitingFor: 'answers', stall: { rules, reason: renderLoopStall('spec', record, Array.isArray(signatures) ? signatures.at(-1) : undefined, rules, [`grill-${round}.md`]) }, record };
  // Gaps the builder can close while building cost no spec round (#399): the job goes on as a clear spec would, and
  // job.mjs hands the gaps to the builder in builder-gaps.md.
  if (result === 'revise' && builderClosable(job, cfg, grill, files)) {
    return { ...(planReviewAhead(job, cfg) ? { stage: 'needs-human', waitingFor: 'plan' } as const : { stage: 'build' } as const), builderGaps: true, record };
  }
  const exhausted = result !== 'ask';
  if (exhausted && round < cfg.maxSpecRounds) return { stage: 'spec', specRound: round + 1, record };
  if (failed) return { stage: 'needs-human', waitingFor: 'answers', exhausted: true, held: failed.map((p) => p.message), record };
  const stop: GrillOutcome = { stage: 'needs-human', waitingFor: 'answers', ...(exhausted ? { exhausted: true } : {}), record };
  if (!grill) return stop;
  const { held, waived } = autoAnswerHeld(job, cfg, grill, files);
  if (held.length) return { ...stop, held };
  return { stage: 'spec', specRound: round + 1, autoAnswered: true, ...(waived.length ? { waived } : {}), record };
}

/**
 * Can the builder close every gap of this spec check while building, so the spec writer need not take another round?
 * True only when the file reads cleanly and holds at least one item; every item is a gap (a question waits for a person);
 * each gap is marked "Builder can close: yes" and "Needs a human: no"; and nothing else would hold an automatic answer
 * (a protected or absolute path, a front-page docs job, a missing recommendation). The automatic-answer budget is not
 * spent by this route, so it is left out of that last test. Pure; never throws.
 */
export function builderClosable(job: Job, cfg: Config = DEFAULT_CONFIG, grill: Partial<ParsedGrill> | null = null, files: readonly string[] | null = null): boolean {
  try {
    if (!grill || !Array.isArray(grill.items)) return false;
    const items = grill.items;
    if (!items.length || !items.every((it) => it?.section === 'gap' && it.builderCanClose === true && it.needsHuman === false)) return false;
    // autoAnswerHeld with an unspent budget of one: only the reasons that are about the items and the job remain.
    const { held } = autoAnswerHeld({ ...job, history: [] }, { ...cfg, maxAutoAnswers: 1 }, grill, files);
    return held.length === 0;
  } catch {
    return false;
  }
}

/** 16 hex of spec.md with what an editor may change unseen removed: a leading BOM, CR line ends, trailing spaces and blank lines. null without a spec. */
function specHash(spec: unknown): string | null {
  if (typeof spec !== 'string') return null;
  const lines = spec.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd());
  while (lines.length && lines.at(-1) === '') lines.pop();
  return sha256(lines.join('\n')).slice(0, 16);
}

/** 16 hex of the sorted string messages of the plain-object probe problems; '' when there are none. */
function probeHash(probes: unknown): string {
  const list: readonly unknown[] = Array.isArray(probes) ? probes : [];
  const messages = list.flatMap((p) => (isPlain(p) && typeof p.message === 'string' ? [p.message] : []));
  return messages.length ? sha256(messages.sort().join('\n')).slice(0, 16) : '';
}
