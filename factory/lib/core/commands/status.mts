// Part of factory/lib/core.mts, split by area: the commands area (#588), what the read-only commands of the job program
// decide: next, status, list, stats, pr-preview, note-check and brief (factory/cli/job/status.mts), and where a brief's
// product charter comes from (baseCharter in factory/cli/job/briefs.mts). None of them writes job state: each decision
// takes the facts its command gathered and returns the lines to print and how the command ends. A command that
// gathers a fact only once an earlier check has passed (status, stats, pr-preview, note-check, brief) decides in
// phases, one function per phase. Callers import from core.mts.
import { BRIEF_ROLES } from '../config/index.mts';
import { budgetAmount, jobBudget } from '../budget.mts';
import { charterFiles, charterGlobs } from '../paths.mts';
import { correctionStats, reviewCommentStats } from '../corrections.mts';
import { formatDuration, renderAttribution } from '../gate/index.mts';
import { renderEvidence } from '../grill/index.mts';
import { lessonCarry, lessonsToPromote, promotionOf } from '../memory/index.mts';
import { renderNextStep } from '../next/index.mts';
import { reviewerYield } from '../routing/index.mts';
import { computeStats, contextReport, growthRules, growthStatus, inputTokenStats, splitTime, stageDurations, stalledJobs } from '../spend/index.mts';
import { listOf } from '../spend/shared.mts';
import { renderBrief, validatePrDescription } from '../text/index.mts';
import { spendVerdictLines, usageReportLines } from './usage.mts';
import type { Config } from '../config-types.mts';
import type { Attribution } from '../gate/index.mts';
import type { BuildNoteCheck } from '../grill/index.mts';
import type { NextContext, NextStep } from '../next/index.mts';
import type { SpendReport } from '../spend/index.mts';
import type { Job } from '../types.mts';
import type { FlagInput, Refusal } from './feedback.mts';
import type { SayLines } from './team.mts';

/** A job as the read-only commands read it: a job.json from the job list, with its id, never changed here. */
export type StatusJob = Readonly<Job & { id: string }>;

// ---------------------------------------------------------------- next

/** The facts next prints from: --json, the job's next step (stepOf) and how the job script is run (NEXT_CTX). */
export interface NextInput {
  readonly json: FlagInput;
  readonly step: NextStep;
  readonly ctx: NextContext;
}

/**
 * Decides what next prints: with --json (bare or with a value, as status and list read it), the job's id, stage,
 * round and next step as one line of JSON;
 * otherwise the job's stage and round, then the step as NEXT: prose.
 */
export function decideNext(job: StatusJob, input: NextInput): SayLines {
  if (input.json) return { kind: 'say', lines: [JSON.stringify({ id: job.id, stage: job.stage, round: job.round, step: input.step })] };
  return { kind: 'say', lines: [`[${job.id}] stage=${job.stage} round=${job.round}\n${renderNextStep(input.step, input.ctx)}`] };
}

// ---------------------------------------------------------------- status and list

/** The first phase of status: run list for every job, or show the job `id` as JSON or as lines. */
export type StatusStart =
  | { readonly kind: 'list' }
  | { readonly kind: 'json'; readonly id: string }
  | { readonly kind: 'lines'; readonly id: string };

/** Decides what status shows: the job list without a job, and with one (an empty id too, which the lookup refuses), the job as JSON under --json or as lines. */
export function decideStatusStart(input: { readonly id: string | undefined; readonly json: FlagInput }): StatusStart {
  if (input.id === undefined) return { kind: 'list' };
  return input.json ? { kind: 'json', id: input.id } : { kind: 'lines', id: input.id };
}

/** Decides what status --json prints for a job: its job.json, indented. */
export function decideStatusJson(job: StatusJob): SayLines {
  return { kind: 'say', lines: [JSON.stringify(job, null, 2)] };
}

/** The facts status prints a job from, beside the job. */
export interface StatusInput {
  /** The time the stage durations run to, in ms. */
  readonly now: number;
  /** The overspend report over every job (spendReport). */
  readonly report: SpendReport;
  /** The job folder's .md files (jobFiles). */
  readonly files: readonly string[];
  readonly step: NextStep;
  readonly ctx: NextContext;
  readonly cfg: Config;
}

/** One job's `budget:` line for status: what it charged and its agent runs since its last grant, against its limits. */
function budgetLine(job: StatusJob, cfg: Config): string | null {
  const b = jobBudget(job, cfg);
  if (b.state === 'off') return null;
  const amount = (n: unknown): string => budgetAmount(n, b.unit).replace(' weighted tokens', '');
  const parts = [
    b.cap === null ? null : `${amount(b.windowSpent)} of ${amount(b.cap).replace('~', '')}${b.unit === 'tokens' ? ' weighted tokens' : ''}`,
    b.runs.cap === null ? null : `${b.runs.count} of ${b.runs.cap} agent runs`,
  ].filter(Boolean);
  return `budget: ${parts.join(', ')} (${b.state}${b.grants ? `, ${b.grants} grant${b.grants === 1 ? '' : 's'}` : ''})${b.problems.length ? `; ${b.problems.join(' ')}` : ''}`;
}

/**
 * Decides what status prints for a job, as one message: its title, stage line, issue and pull request, time per stage,
 * growth, budget, usage and overspend verdict, its files and its next step; a line with nothing to show is left out.
 */
export function decideStatus(job: StatusJob, input: StatusInput): SayLines {
  const { cfg, report } = input;
  const d = stageDurations(job, input.now);
  const text = [
    `${job.id}: ${job.title}`,
    `stage=${job.stage} round=${job.round} risk=${job.risk || '?'} surfaces=${listOf(job.surfaces).join(',') || '-'} gateFailures=${job.gateFailures}`,
    job.url ? `issue: ${job.url}` : null,
    job.pr ? `pr:    ${job.pr.url}` : null,
    `time:  ${Object.entries(d).map(([s, ms]) => `${s} ${formatDuration(ms)}`).join(', ')}`,
    growthStatus(job, growthRules(cfg.growth)),
    budgetLine(job, cfg),
    ...usageReportLines(job, cfg.pricing),
    ...spendVerdictLines(Object.hasOwn(report.byJob, job.id) ? report.byJob[job.id] : null, report.rules),
    `files: ${input.files.join(', ')}`,
    renderNextStep(input.step, input.ctx),
  ].filter(Boolean).join('\n');
  return { kind: 'say', lines: [text] };
}

/**
 * Decides what list prints: every job as JSON under --json, a note when there is none, and otherwise one line per job
 * with its stage, id, risk and round, why it waits when it waits on a human, and how long it has stalled when it has.
 */
export function decideList(jobs: readonly StatusJob[], input: { readonly json: FlagInput; readonly now: number }): SayLines {
  if (input.json) return { kind: 'say', lines: [JSON.stringify(jobs, null, 2)] };
  if (!jobs.length) return { kind: 'say', lines: ['No jobs yet.'] };
  const stalled = stalledJobs(jobs, input.now);
  return {
    kind: 'say',
    lines: jobs.map((j) => {
      const line = `${String(j.stage).padEnd(12)} ${j.id.padEnd(44)} risk=${(j.risk || '?').padEnd(6)} round=${j.round}${j.stage === 'needs-human' ? `  <- ${j.blockedReason}` : ''}`;
      const mark = Object.hasOwn(stalled, j.id) ? stalled[j.id] ?? null : null;
      return mark ? `${line}  stalled? ${formatDuration(mark.inStageMs)} in ${mark.stage}, typical ${formatDuration(mark.typicalMs)}` : line;
    }),
  };
}

// ---------------------------------------------------------------- stats

/** The first phase of stats: a refusal of a bad --split, or go on to read the lessons and jobs with the split time. */
export type StatsStart = Refusal | { readonly kind: 'gather'; readonly split: number | null };

/** Decides whether stats can run: --split, when given, must be a date or a UTC time. Checked before anything is read. */
export function decideStatsStart(input: { readonly split: FlagInput }): StatsStart {
  const split = input.split === undefined ? null : splitTime(input.split);
  if (input.split !== undefined && split === null) return { kind: 'refuse', message: 'stats --split takes a date: YYYY-MM-DD, or a UTC time such as 2026-12-01T09:30:00Z.' };
  return { kind: 'gather', split };
}

/** The facts stats reports on, read in this order: the lessons, the jobs, the overspend report, each job's lesson set. */
export interface StatsInput {
  readonly lessons: readonly unknown[];
  readonly jobs: readonly StatusJob[];
  readonly report: SpendReport;
  /** Each job's lessons.json text, null when missing, false when unreadable (jobText), in job order. */
  readonly lessonSets: readonly { readonly job: string; readonly set: string | false | null }[];
  readonly split: number | null;
  readonly cfg: Config;
}

/**
 * Decides what stats prints: one JSON object of the job statistics, the lessons and those to promote or landed, the
 * overspend report without its per-job verdicts, input tokens around the split, context fill, corrections, reviewer
 * yield, lesson carry and review comments.
 */
export function decideStats(input: StatsInput): SayLines {
  const { lessons, jobs, cfg } = input;
  const promoted = lessonsToPromote(lessons, cfg).map((l) => {
    // lessonsToPromote gives only lessons that have a promotion.
    const p = promotionOf(l, cfg);
    return { id: l.id, seen: l.seen, text: l.text, state: p?.state, kind: p?.kind, issue: p?.issue };
  });
  const lessonsLanded = lessons.filter((l) => promotionOf(l, cfg)?.state === 'landed').length;
  // byJob is left out: it would repeat every job, and status <job> prints one job's verdict.
  const { byJob, ...overspend } = input.report;
  return { kind: 'say', lines: [JSON.stringify({ ...computeStats(jobs, cfg.pricing, growthRules(cfg.growth)), lessons: lessons.length, lessonsToPromote: promoted, lessonsLanded, overspend, inputTokens: inputTokenStats(jobs, input.split), context: contextReport(jobs), corrections: correctionStats(jobs), reviewerYield: reviewerYield(jobs), lessonCarry: lessonCarry(lessons, input.lessonSets), reviewComments: reviewCommentStats(jobs) }, null, 2)] };
}

// ---------------------------------------------------------------- pr-preview

/**
 * Decides whether pr-preview can print the pull request description: pr.md must be in the job folder `dir` (`text`
 * null when it is not) and in the required format; the command then prints it as it will be posted.
 */
export function decidePrPreview(input: { readonly dir: string; readonly text: string | null }): Refusal | { readonly kind: 'print' } {
  if (input.text === null) return { kind: 'refuse', message: `pr.md is missing from ${input.dir}.` };
  const problems = validatePrDescription(input.text);
  if (problems.length) return { kind: 'refuse', message: `pr.md is not in the required format:\n${problems.map((p) => `  - ${p}`).join('\n')}` };
  return { kind: 'print' };
}

// ---------------------------------------------------------------- note-check

/** Decides whether note-check has a build to check: the job's worktree must be set and exist. */
export function decideNoteCheckStart(job: StatusJob, input: { readonly worktreeExists: boolean }): Refusal | { readonly kind: 'check'; readonly worktree: string } {
  const wt = job.worktree;
  if (!wt || !input.worktreeExists) return { kind: 'refuse', message: `Job ${job.id} has no worktree, so there is no build to check.` };
  return { kind: 'check', worktree: wt };
}

/** The facts note-check reads from the worktree, in this order: whether it is dirty, its HEAD, then the build note's check. */
export interface NoteCheckFacts {
  readonly dirty: boolean;
  readonly head: string;
  /** The build note's file name, build-<round>.md. */
  readonly note: string;
  readonly evidence: BuildNoteCheck;
  /** Whether the job records where its attribution check starts (hasAttribution). */
  readonly attributionRecorded: boolean;
}

/** What note-check prints before the attribution check, and whether that check reads the commits or is skipped. */
export interface NoteCheckReport {
  readonly kind: 'report';
  readonly lines: readonly string[];
  readonly attribution: 'read' | 'skip';
}

/**
 * Decides what note-check prints of the build note: which note against which commits, a warning when the worktree has
 * uncommitted changes, and the evidence; then the commits' attribution is read only for a job that records where it
 * starts.
 */
export function decideNoteCheckReport(job: StatusJob, facts: NoteCheckFacts): NoteCheckReport {
  return {
    kind: 'report',
    lines: [
      `note-check ${job.id}: ${facts.note} against ${job.baseRef}...HEAD (${facts.head.slice(0, 7)})`,
      ...(facts.dirty ? ['Uncommitted changes in the worktree. Commit everything, then run note-check again: the gate reads HEAD and fails a dirty worktree.'] : []),
      renderEvidence(facts.evidence, job.round),
    ],
    attribution: facts.attributionRecorded ? 'read' : 'skip',
  };
}

/** How note-check ends: `lines` printed, then a pass, or a failure with `message`. */
export type NoteCheckOutcome =
  | { readonly kind: 'pass'; readonly lines: readonly string[] }
  | { readonly kind: 'fail'; readonly lines: readonly string[]; readonly message: string };

/**
 * Decides how note-check ends, from its facts and the attribution check (null when skipped): the attribution line, then
 * a failure counting the evidence problems, a dirty worktree and failed attribution, or the line that it passes.
 */
export function decideNoteCheckOutcome(facts: NoteCheckFacts, attribution: Attribution | null): NoteCheckOutcome {
  const line = attribution ? renderAttribution(attribution) : 'Commit attribution: not checked, because this job has not been through the gate since the check was added. The next gate exempts the commits already on the branch.';
  const n = facts.evidence.problems.length + (facts.dirty ? 1 : 0) + (attribution && !attribution.pass ? 1 : 0);
  if (n) return { kind: 'fail', lines: [line], message: `${facts.note} has ${n} problem(s), listed above. Fix them, commit, and run note-check again.` };
  return { kind: 'pass', lines: [line, `No problems: ${facts.note} passes the gate's build-note check.`] };
}

// ---------------------------------------------------------------- brief

/** Decides whether brief can run: --role, when given, must name a brief role; without it the full brief is printed. */
export function decideBriefStart(input: { readonly role: FlagInput }): Refusal | { readonly kind: 'load'; readonly role: string | null } {
  const role = input.role ?? null;
  if (role !== null && (typeof role !== 'string' || !BRIEF_ROLES.includes(role))) return { kind: 'refuse', message: `--role must be one of: ${BRIEF_ROLES.join(', ')}. Omit --role for the full brief.` };
  return { kind: 'load', role };
}

/** Decides whether brief can go on with the job's lessons (lessonsForJob): not when its lesson set cannot be read. */
export function decideBriefLessons(read: { readonly ok: true; readonly lessons: unknown } | { readonly ok: false; readonly problem: string }): Refusal | { readonly kind: 'render'; readonly lessons: unknown } {
  return read.ok ? { kind: 'render', lessons: read.lessons } : { kind: 'refuse', message: read.problem };
}

/** The facts a brief is made from, read in this order after the lessons; renderBrief reads them. */
export interface BriefInput {
  readonly lessons: readonly unknown[];
  readonly role: string | null;
  /** The product charter files on the base branch (baseCharter), null when the base cannot be listed. */
  readonly charter: readonly string[] | null;
  readonly earlier: unknown;
  readonly scope: unknown;
  readonly atlas: boolean;
  readonly notes: boolean;
  readonly profile: boolean;
  readonly guidelines: unknown;
  readonly cfg: Config;
}

/** Decides what brief prints: the job's brief for `role`, or the full brief without one (renderBrief). */
export function decideBrief(job: StatusJob, input: BriefInput): SayLines {
  return { kind: 'say', lines: [renderBrief(job, input.lessons, input.cfg, input.charter, input.role, input.earlier, input.scope, input.atlas, input.notes, input.profile, input.guidelines)] };
}

/** Where a brief's product charter comes from: known at once (none configured, or no base to list), or by listing `ref`. */
export type BaseCharterStart =
  | { readonly kind: 'known'; readonly files: string[] | null }
  | { readonly kind: 'list-tree'; readonly ref: string };

/**
 * Decides how the product charter files on the base branch are found: none when the config names no charter, unknown
 * (null) when the job has no base, and otherwise by listing every file of the job's base ref.
 */
export function decideBaseCharterStart(job: Readonly<Job>, cfg: Config): BaseCharterStart {
  if (!charterGlobs(cfg).length) return { kind: 'known', files: [] };
  if (!job.baseRef) return { kind: 'known', files: null };
  return { kind: 'list-tree', ref: job.baseRef };
}

/** Decides the charter files from the base ref's listing (`git ls-tree -z` output): those the charter names, or null when it failed. */
export function decideBaseCharter(listing: { readonly ok: boolean; readonly out: string }, cfg: Config): string[] | null {
  return listing.ok ? charterFiles(listing.out.split('\0').filter(Boolean), cfg) : null;
}
