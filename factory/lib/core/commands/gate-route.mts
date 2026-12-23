// Part of factory/lib/core.mts, split by area: the commands area (#588), what a passing gate decides about the job's
// routing (factory/cli/job/gate-reroute.mts and gate-panel.mts): the surfaces and reviewers the diff adds and the
// return to design (decideReroute), who reviews the round and the range each reads (decidePanel,
// decideReviewRanges), and the rework scope the next round's review is judged on. Each reads git or the job folder
// between its steps, so the decisions come in phases. Callers import from core.mts.
import { LINE_BREAKERS, SHA } from '../base.mts';
import { decidePanel, decideReviewRanges, lastReviewed } from '../gate/index.mts';
import { decideReroute, renderReroute } from '../routing/index.mts';
import { reviewRange } from '../review-loop.mts';
import { decideReworkScope } from '../spec/index.mts';
import { detectedSloppy } from '../spend/index.mts';
import { dig, isPlain } from '../values.mts';
import type { Config } from '../config-types.mts';
import type { LastReview, PanelDecision, PanelResolution, ReviewRange } from '../gate/index.mts';
import type { AddedReviewer, AddedSurface, RerouteAdded, SizeReason } from '../routing/index.mts';
import type { DetectedSloppy } from '../spend/index.mts';
import type { CommandJob } from './feedback.mts';

/** A gate file with one more section at its end. */
export const appendSection = (text: string, section: string): string => `${text.trimEnd()}\n\n${section}`;

/** One entry of job.reroutes: what a passing gate added, and the lessons its new surfaces brought (or why they did not). */
export interface RerouteEntry {
  readonly round: number;
  readonly at: string;
  readonly gated: string | undefined;
  readonly surfaces: { readonly name: string; readonly paths: string[] }[];
  readonly reviewers: AddedReviewer[];
  readonly size?: SizeReason;
  readonly redesign?: string[];
  readonly lessons?: string[];
  readonly lessonsProblem?: string;
}

/** What a passing gate's re-route does, in order: the fields to assign, the reviewers and the plan's stages, the gate file's section, the return to design, and whether the lesson set grows. */
export interface GateReroute {
  readonly added: RerouteAdded;
  /** In this key order: the job's surfaces when one was added, and job.reroutes with the new entry when anything was. */
  readonly changes: { readonly surfaces?: unknown[]; readonly reroutes?: unknown[] };
  /** The job's reviewers when one was added (the job keeps those it can store), else null. */
  readonly reviewers: unknown[] | null;
  /** The plan's stages when they changed and the job has a plan, else null. */
  readonly stages: unknown[] | null;
  readonly section: string;
  /** The surfaces that send the job back to design, or null. */
  readonly redesign: readonly string[] | null;
  /** Whether the new surfaces' lessons are added to the job's lesson set (the entry added surfaces, and the job has a set). */
  readonly extendLessons: boolean;
}

/**
 * Decides what a passing gate adds to the job's routing (decideReroute, add-only): the surfaces and reviewers the diff
 * touches but the classification missed, and the simplification reviewer a large diff brings, recorded as one
 * job.reroutes entry stamped `now` (with size when the size rule fired, and the surfaces that send it back to design);
 * the gate file's "## Re-route" section; and, for an entry that added surfaces and a job with a lesson set, the
 * lessons the new surfaces bring.
 */
export function decideGateReroute(job: CommandJob & { readonly reroutes?: unknown }, input: { readonly files: readonly string[]; readonly hasLessonSet: boolean; readonly now: number; readonly cfg: Config }): GateReroute {
  const stats = job.lastGate?.stats;
  const lines = stats && typeof stats === 'object' ? stats.added + stats.removed : NaN;
  const d = decideReroute({ job, files: input.files, lines }, input.cfg);
  const { surfaces, reviewers, size, redesign } = d.added;
  const entry: RerouteEntry | null = surfaces.length || reviewers.length
    ? {
      round: job.round, at: new Date(input.now).toISOString(), gated: job.lastGate?.head, surfaces: surfaces.map((s) => ({ name: s.name, paths: s.paths.slice(0, 20) })), reviewers,
      ...(size && { size }), ...(redesign && { redesign: redesign.surfaces.map((s) => s.name) }),
    }
    : null;
  const reroutes: unknown[] = Array.isArray(job.reroutes) ? job.reroutes : [];
  return {
    added: d.added,
    changes: { ...(surfaces.length ? { surfaces: d.surfaces } : {}), ...(entry ? { reroutes: [...reroutes, entry] } : {}) },
    reviewers: reviewers.length ? d.reviewers : null,
    stages: d.stages && isPlain(job.plan) ? d.stages : null,
    section: `## Re-route\n\n${renderReroute(d.added)}`,
    redesign: redesign ? entry?.redesign ?? [] : null,
    // An entry is made whenever surfaces were added.
    extendLessons: Boolean(entry && surfaces.length && input.hasLessonSet),
  };
}

/** job.reroutes with its last entry given the lessons the set grew by, or why it did not grow (`lessonsProblem`). */
export function rerouteWithLessons(reroutes: unknown, more: { readonly lessons: string[] } | { readonly lessonsProblem: string }): unknown[] {
  const list: unknown[] = Array.isArray(reroutes) ? reroutes : [];
  const last = list.at(-1);
  return isPlain(last) ? [...list.slice(0, -1), { ...last, ...more }] : list;
}

/** Why a re-route did not extend the job's lesson set: the memory cannot be read, is not a list, or the extension failed with `code`. */
export const REROUTE_LESSONS = {
  unreadable: 'factory/memory/lessons.json cannot be read, so the job\'s lesson set was not extended.',
  notList: 'factory/memory/lessons.json is not a list of lessons, so the job\'s lesson set was not extended.',
  failed: (code: string): string => `The job's lesson set was not extended: ${code}.`,
};

/** The gate's return to design, in order: the plan review made due, the plan's design and spec check stages, the spec round, the gate's counters, and the move. */
export interface SendBack {
  readonly changes: { readonly planReview: true; readonly planApproved: false };
  readonly plan: { readonly design: true; readonly specCheck: boolean } | null;
  readonly counters: { readonly specRound: number; readonly gateFailures: 0; readonly gateSignatures: readonly never[] };
  readonly note: string;
}

/**
 * Decides the gate's return to design: a human plan review made due whatever the config says, the design and spec
 * check stages on the plan, the spec round moved on when its spec check already ran (grill-<specRound>.md exists), the
 * gate's failure counters cleared, and the move to design. The review round, verdicts and lastGate stay: no review was spent.
 */
export function decideSendBack(job: CommandJob, input: { readonly names: readonly string[]; readonly grillExists: boolean; readonly cfg: Config }): SendBack {
  const plan = job.plan;
  return {
    changes: { planReview: true, planApproved: false },
    plan: isPlain(plan) ? { design: true, specCheck: plan.specCheck === true || Boolean(input.cfg.specReview) } : null,
    counters: { specRound: input.grillExists ? job.specRound + 1 : job.specRound, gateFailures: 0, gateSignatures: [] },
    note: `re-route: ${input.names.join(', ')}`,
  };
}

/** The ticket comment for a gate re-route: the return to design, the reviewers the touched surfaces brought, and the one a large diff brought. */
export function gateRerouteComment(job: CommandJob, { surfaces, reviewers, size, redesign }: RerouteAdded): string {
  const named = (list: readonly AddedSurface[]): string => list.map((s) => `${s.name} (${String(s.paths[0]).replace(LINE_BREAKERS, ' ')})`).join(', ');
  const touched = named(surfaces);
  const bySurface = reviewers.filter((r) => !size || r.name !== 'simplification').map((r) => r.name);
  const why = [
    ...(redesign ? [`the plan did not cover ${named(redesign.surfaces)}, so the job goes back to design and spec, and a human reviews the plan before it builds again`] : []),
    ...(bySurface.length ? [`the build touches ${touched}, so ${bySurface.join(', ')} now review it`] : []),
    ...(size ? [`the diff has ${size.lines} changed lines, so simplification now reviews it`] : []),
  ];
  const stages = dig(job.plan, 'stages') || [];
  return `${why.join(', and ')}, from round ${job.round}. Pipeline: ${(Array.isArray(stages) ? stages : []).join(' → ')}.`;
}

// ---------------------------------------------------------------- the review panel

/** The reviewed head a reopened round's resolution is read from, or null when the round was not reopened with one. */
export function panelResolutionHead(job: CommandJob & { readonly reopened?: unknown }): string | null {
  if (dig(job.reopened, 'round') !== job.round) return null;
  const reviewed = dig(job.reopened, 'reviewedHead');
  return !reviewed || typeof reviewed !== 'string' ? null : reviewed;
}

/**
 * The parts of `git merge-tree --write-tree --name-only -z` output the panel reads: the merged tree, the conflicted
 * paths (each once, in git's order), and the paths of the binary and modify/delete conflicts, which are all conflict.
 */
export function mergeTreeConflicts(out: string): { readonly tree: string; readonly conflicted: string[]; readonly wholeFile: string[] } {
  const [tree = '', ...rest] = out.split('\0');
  const end = rest.indexOf('') < 0 ? rest.length : rest.indexOf('');
  const conflicted = [...new Set(rest.slice(0, end))];
  // Messages follow: <number of paths>, the paths, a stable conflict type, the message text.
  const wholeFile: string[] = [];
  for (let i = end + 1; i < rest.length && rest[i];) {
    const n = Number(rest[i]);
    const paths = rest.slice(i + 1, i + 1 + n);
    if (['CONFLICT (binary)', 'CONFLICT (modify/delete)'].includes(String(rest[i + 1 + n]))) wholeFile.push(...paths);
    i += n + 3;
  }
  return { tree, conflicted, wholeFile };
}

/** Who reviews the round, and the last commit each reviewer reviewed, whose ancestry the ranges need. */
export interface PanelStart {
  readonly panel: PanelDecision;
  readonly gated: string | undefined;
  readonly last: Record<string, LastReview | null>;
  /** The reviewed commits to ask git about, each once: a full sha other than the gated commit. */
  readonly commits: readonly string[];
}

/** Decides who reviews this round and what each read last (decidePanel over the reopened round's resolution, lastReviewed), and which commits git is asked about. */
export function decidePanelStart(job: CommandJob & { readonly reopened?: unknown; readonly reviewers: readonly { readonly name: string }[] }, input: { readonly resolution: PanelResolution | null; readonly cfg: Config }): PanelStart {
  const verdicts = job.verdicts ?? {};
  const panel = decidePanel({ reopened: isPlain(job.reopened) ? job.reopened : undefined, previous: verdicts[job.round - 1] || {}, resolution: input.resolution }, job, input.cfg);
  const gated = job.lastGate?.head;
  const last = lastReviewed(job.verdicts, panel.reviewers, job.round);
  const commits: string[] = [];
  if (typeof gated === 'string' && SHA.test(gated)) {
    for (const seen of Object.values(last)) {
      const c = dig(seen, 'commit');
      if (typeof c !== 'string' || !SHA.test(c) || c === gated || commits.includes(c)) continue;
      commits.push(c);
    }
  }
  return { panel, gated, last, commits };
}

/** What git says of one reviewed commit: whether it is an ancestor of the gated commit, and how many merges came since (each null on a git error). */
export interface RangeProbe {
  readonly commit: string;
  readonly ancestor: boolean | null;
  readonly merges: number | null;
}

/** The panel and its ranges to record as job.panels[round], and the gate file's "## Review panel" section. */
export interface PanelRecord {
  readonly panels: Record<string, unknown>;
  readonly section: string;
}

/** Decides the round's panel record (decideReviewRanges over git's answers) and the "## Review panel" section the approver reads at the end of the gate file. */
export function decidePanelRecord(job: CommandJob & { readonly baseRef: string; readonly panels?: unknown }, start: PanelStart, probes: readonly RangeProbe[]): PanelRecord {
  const { panel, gated, last } = start;
  const facts: Record<string, { ancestor: boolean | null; merges: number | null }> = Object.create(null);
  for (const p of probes) facts[p.commit] = { ancestor: p.ancestor, merges: p.merges };
  const ranges: Record<string, ReviewRange> = decideReviewRanges({ reviewers: panel.reviewers, verdicts: job.verdicts, round: job.round, gated, facts });
  const panels: Record<string, unknown> = isPlain(job.panels) ? job.panels : {};
  const rangeLine = (name: string): string => {
    const range = reviewRange(ranges, name);
    return `Range for ${name}: ${range ? `${range} (delta since round ${last[name]?.round})` : `whole diff, ${job.baseRef}...HEAD (${ranges[name]?.rule})`}.`;
  };
  return {
    panels: { ...panels, [String(job.round)]: { ...panel, ranges } },
    section: `## Review panel\n\nRule: ${panel.rule}. Reviewers: ${panel.reviewers.join(', ')}. Reason: ${panel.reason}.\nBeyond the conflict: ${panel.beyond.join(', ') || 'none'}.\n${panel.reviewers.map(rangeLine).join('\n')}`,
  };
}

// ---------------------------------------------------------------- the rework scope

/** What the rework scope reads first: the last round's verdicts and the gated commit, and, when that round failed at a readable commit, the failed reviewers and that commit. */
export interface ReworkStart {
  readonly previous: unknown;
  readonly head: string | null;
  readonly probe: { readonly failed: readonly string[]; readonly commit: string; readonly head: string } | null;
}

/** Decides what the rework scope check reads for round job.round: the failed reviewers' review files and the history since the failed commit, only when there is one. */
export function decideReworkStart(job: CommandJob): ReworkStart {
  const previous = job.verdicts?.[job.round - 1];
  const head = job.lastGate?.head ?? null;
  const failed = previous && typeof previous === 'object' ? Object.keys(previous).filter((name) => previous[name]?.verdict === 'fail') : [];
  const commit = failed.length ? dig(previous, String(failed[0]), 'commit') : null;
  if (typeof commit !== 'string' || !SHA.test(commit) || typeof head !== 'string' || !SHA.test(head)) return { previous, head, probe: null };
  return { previous, head, probe: { failed, commit, head } };
}

/** The rework scope's sloppy work, once per round: decideReworkScope over its facts. */
export const reworkSloppy = (facts: unknown): DetectedSloppy[] => detectedSloppy('rework-scope', decideReworkScope(facts));
