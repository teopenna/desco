// Part of factory/lib/core.mts: the spend area (#574), whose public names spend/index.mts lists.
// One job's timeline: each stage visit with its usage, verdicts, sloppy work and approvals.
// Callers import from core.mts, not from here.
import { TERMINAL } from '../config/index.mts';
import { isOneOf, isPlain, lookup, timeOf } from '../values.mts';
import { isFiniteNumber, isSafeInt, listOf } from './shared.mts';
import { summarizeUsage } from './usage.mts';
import type { UsageBucket } from './usage.mts';

// ---------------------------------------------------------------- job timeline

// The fixed agent of each stage that has one. `review` names its reviewers from their verdicts instead.
// Read only through Object.hasOwn, so a stage named `constructor` finds nothing.
const STAGE_AGENTS: Readonly<Record<string, string>> = {
  intake: 'factory-intake', decompose: 'factory-decompose', design: 'factory-design', spec: 'factory-spec',
  grill: 'factory-grill', build: 'factory-builder', approve: 'factory-approver',
};
// The stage whose last visit a job file belongs to, by its whole name. `feedback-<n>.md` is matched to
// the visit whose note is `human feedback <n>` before these are tried; any other name fits no visit.
const FEEDBACK_FILE = /^feedback-([0-9]+)\.md$/;
const FILE_STAGES: readonly (readonly [RegExp, string])[] = [
  [/^(?:issue|intake)\.md$/, 'intake'],
  [/^decompose\.md$/, 'decompose'],
  [/^design(?:-[0-9]+)?\.md$/, 'design'],
  [/^(?:spec(?:-[0-9]+)?|probes-[0-9]+)\.md$/, 'spec'],
  [/^grill-[0-9]+\.md$/, 'grill'],
  [/^(?:build-[0-9]+|pr)\.md$/, 'build'],
  [/^gate-[0-9]+\.md$/, 'gate'],
  [/^review-[0-9]+-[a-z0-9-]+\.md$/, 'review'],
  [/^(?:decision|base-[0-9]+)\.md$/, 'approve'],
];

/** A review verdict placed on a timeline. */
export interface TimelineVerdict {
  round: number | null;
  reviewer: string;
  verdict: string;
  summary: string;
}

/** A sloppy-work entry placed on a timeline. */
export interface TimelineSloppy {
  kind: string;
  round: number | null;
  detail: string | null;
}

/** The approval decision placed on a timeline. */
export interface TimelineApproval {
  decidedBy: string | null;
  recommendation: string | null;
  reason: string;
  escalations: string[];
}

/** One visit of a job to a stage, with what happened in it. */
export interface TimelineVisit {
  stage: string;
  at: string | null;
  ms: number | null;
  note: string | null;
  agents: string[];
  models: string[];
  usage: UsageBucket | null;
  files: string[];
  verdicts: TimelineVerdict[];
  sloppyWork: TimelineSloppy[];
  approval: TimelineApproval | null;
}

/** What fits no visit of a timeline. */
export interface TimelineOutside {
  usage: { stage: string; models: string[]; usage: UsageBucket }[];
  verdicts: TimelineVerdict[];
  sloppyWork: TimelineSloppy[];
  approval: TimelineApproval | null;
  files: string[];
}

/** A job's timeline for the dashboard. */
export interface JobTimeline {
  id: string | null;
  title: string | null;
  stage: string | null;
  mergedBy: string | null;
  round: number | null;
  gateFailures: number | null;
  filesChanged: number | null;
  unreadable: boolean;
  visits: TimelineVisit[];
  outside: TimelineOutside;
}

const emptyTimeline = (): JobTimeline => ({
  id: null, title: null, stage: null, mergedBy: null, round: null, gateFailures: null, filesChanged: null,
  unreadable: true, visits: [], outside: { usage: [], verdicts: [], sloppyWork: [], approval: null, files: [] },
});

// A plain history item with a stage.
const staged = (h: unknown): h is Record<string, unknown> & { stage: string } => isPlain(h) && typeof h.stage === 'string' && h.stage !== '';

/**
 * A job's timeline for the dashboard: one visit per well-formed history item, in history order, with its
 * duration, its stage's agent, and the usage, review verdicts, sloppy work and approval placed on it by
 * time (the last visit of the item's stage started at or before the item's time) and the job files placed
 * on it by name. What fits no visit goes under `outside`, never guessed. `files` is the job folder's file
 * names; `now` (ms) ends an open last visit. No transcript id, run or worktree path is copied out.
 * Never throws: a job that is not a plain object, or one whose reading throws, gives the empty timeline.
 */
export function jobTimeline(job: unknown, files: unknown, pricing: unknown, now?: unknown): JobTimeline {
  try {
    if (!isPlain(job)) return emptyTimeline();
    const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
    const int = (v: unknown): number | null => (isSafeInt(v) ? v : null);
    const history = listOf(job.history).filter(staged);
    const starts = history.map((h) => timeOf(h.at));
    const openEnd = isFiniteNumber(now) ? now : Date.now();
    const visits = history.map((h, i): TimelineVisit => {
      const start = starts[i] ?? NaN;
      const end = i + 1 < history.length ? starts[i + 1] ?? NaN : isOneOf(TERMINAL, h.stage) ? start : openEnd;
      const agent = lookup(STAGE_AGENTS, h.stage);
      return {
        stage: h.stage, at: text(h.at), ms: Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null,
        note: text(h.note), agents: agent !== undefined ? [agent] : [],
        models: [], usage: null, files: [], verdicts: [], sloppyWork: [], approval: null,
      };
    });
    const outside: TimelineOutside = { usage: [], verdicts: [], sloppyWork: [], approval: null, files: [] };
    const place = (stage: unknown, at: unknown): TimelineVisit | undefined => {
      const t = timeOf(at);
      if (!Number.isFinite(t)) return undefined;
      return visits.findLast((v, i) => v.stage === stage && (starts[i] ?? NaN) <= t);
    };

    const placedUsage = new Map<TimelineVisit, Record<string, unknown>[]>();
    const unplacedUsage = new Map<string, Record<string, unknown>[]>();
    const group = <K,>(map: Map<K, Record<string, unknown>[]>, key: K, r: Record<string, unknown>): void => {
      const list = map.get(key);
      if (list) list.push(r);
      else map.set(key, [r]);
    };
    for (const r of listOf(job.usage)) {
      if (!isPlain(r)) continue;
      const stage = typeof r.stage === 'string' && r.stage.startsWith('review-') ? 'review' : r.stage;
      const visit = place(stage, typeof r.recordedAt === 'string' ? r.recordedAt : r.at);
      if (visit) group(placedUsage, visit, r);
      else group(unplacedUsage, typeof r.stage === 'string' && r.stage ? r.stage : 'unknown', r);
    }
    const summary = (records: Record<string, unknown>[]): { models: string[]; usage: UsageBucket } => {
      const { total, byModel } = summarizeUsage(records, pricing);
      return { models: Object.keys(byModel), usage: total };
    };
    for (const [visit, records] of placedUsage) Object.assign(visit, summary(records));
    outside.usage = [...unplacedUsage].map(([stage, records]) => ({ stage, ...summary(records) }));

    if (isPlain(job.verdicts)) {
      for (const [key, round] of Object.entries(job.verdicts)) {
        if (!isPlain(round)) continue;
        for (const [reviewer, v] of Object.entries(round)) {
          if (!isPlain(v) || typeof v.verdict !== 'string') continue;
          const item = { round: int(Number(key)), reviewer, verdict: v.verdict, summary: typeof v.summary === 'string' ? v.summary : '' };
          (place('review', v.at)?.verdicts ?? outside.verdicts).push(item);
        }
      }
    }
    for (const visit of visits) {
      if (visit.stage === 'review') visit.agents = [...new Set(visit.verdicts.map((v) => 'factory-reviewer-' + v.reviewer))];
    }

    for (const e of listOf(job.sloppyWork)) {
      if (!isPlain(e) || typeof e.kind !== 'string') continue;
      (place(e.stage, e.at)?.sloppyWork ?? outside.sloppyWork).push({ kind: e.kind, round: int(e.round), detail: text(e.detail) });
    }

    const a = job.approval;
    if (isPlain(a)) {
      const approval = {
        decidedBy: text(a.decidedBy), recommendation: text(a.recommendation), reason: typeof a.reason === 'string' ? a.reason : '',
        escalations: listOf(a.escalations).filter((x) => typeof x === 'string'),
      };
      const visit = place('approve', a.at);
      if (visit) visit.approval = approval;
      else outside.approval = approval;
    }

    for (const name of listOf(files)) {
      if (typeof name !== 'string') continue;
      const feedback = FEEDBACK_FILE.exec(name);
      const stage = FILE_STAGES.find(([pattern]) => pattern.test(name))?.[1];
      const visit = feedback
        ? visits.findLast((v) => v.note === `human feedback ${feedback[1]}`)
        : stage && visits.findLast((v) => v.stage === stage);
      (visit ? visit.files : outside.files).push(name);
    }

    return {
      id: text(job.id), title: text(job.title), stage: text(job.stage), mergedBy: text(job.mergedBy),
      round: int(job.round), gateFailures: int(job.gateFailures), filesChanged: int(job.filesChanged),
      unreadable: false, visits, outside,
    };
  } catch {
    return emptyTimeline();
  }
}
