// Part of factory/lib/core.mts: the next area (#578), whose public names next/index.mts lists.
// The next step of a job as data: nextStep and the shapes it gives. Pure functions, no I/O.
// Callers import from core.mts, not from here.
import type { Config } from '../config-types.mts';
import type { ReviewJob } from '../review.mts';
import type { ResumeFallback } from '../spend/index.mts';
import type { Job } from '../types.mts';
import { DEFAULT_CONFIG } from '../config/index.mts';
import { afterReviews } from '../review.mts';
import { CUSTOM_REVIEWER_AGENT, reviewerAgent } from '../routing/index.mts';
import { hostWaitDeadline, waitingOnChecks } from '../host.mts';
import { resumeDecision, retroReason } from '../spend/index.mts';
import { dig, isObject, isPlain, lookup } from '../values.mts';
import { reviewRange, roundReviewers } from '../review-loop.mts';

// ---------------------------------------------------------------- the next step as data

/** A slot in `models` that one agent stage runs on. */
type ModelSlot = 'intake' | 'decompose' | 'design' | 'spec' | 'grill' | 'builder' | 'approver';

/** Each stage an agent works in: its agent, its slot in `models`, and the follow-up command its RESULT: line feeds. */
const AGENT_STAGES: Readonly<Record<string, readonly [agent: string, slot: ModelSlot, command: string]>> = {
  intake: ['factory-intake', 'intake', 'intake'],
  decompose: ['factory-decompose', 'decompose', 'split'],
  design: ['factory-design', 'design', 'design-done'],
  spec: ['factory-spec', 'spec', 'spec-done'],
  grill: ['factory-grill', 'grill', 'grill'],
  acceptance: ['factory-acceptance', 'spec', 'acceptance-done'],
  build: ['factory-builder', 'builder', 'gate'],
  approve: ['factory-approver', 'approver', 'approve'],
};

/** The skill's prompt for one agent run, character for character; a reviewer's adds its range, and a custom reviewer's its name (#483). */
const promptFor = (job: Job, jobDir: string, range: string | null | undefined, custom: string | null = null): string => `Job ${job.id}. Job dir: ${jobDir}. Worktree: ${job.worktree}. Round: ${job.round}. Spec round: ${job.specRound}.${range === undefined ? '' : ` Review range: ${range ?? 'whole diff'}.`}${custom === null ? '' : ` Custom reviewer: ${custom}.`} Follow your agent instructions.`;

/** The retro batch as nextStep reads it (retroBatch's answer). */
export interface NextBatch {
  due: boolean;
  pending: number;
  size: number;
  ids: string[];
}

/** A local split's status as nextStep reads it (localSplitStatus's answer). */
export interface NextSplit {
  open: boolean;
  summary: string;
}

/** What nextStep knows besides the job. */
export interface NextFacts {
  config?: Config;
  jobDir: string;
  now: number;
  batch?: NextBatch | null;
  localSplit?: NextSplit | null;
}

/** The job.mjs command an agent's RESULT: line feeds, and which RESULT_SHAPES entry reads that line. */
export interface FollowUp {
  command: string;
  args: (string | undefined)[];
  result: string;
}

/** One agent run a step asks for. `reviewer` and `range` are set for a reviewer's run only. */
export interface NextTask {
  agent: string;
  model: string;
  reviewer: string | null;
  range: string | null;
  usageStage: string;
  prompt: string;
  followUp: FollowUp;
}

/** The earlier agent run NEXT: names to continue. */
export interface ContinueRun {
  agentRun: string;
  idleMinutes: number;
  contextTokens: number;
}

/** The host's checks a merge waits on: the ones still running (null when the host has not said) and the deadline. */
export interface HostChecks {
  blockers: string[] | null;
  until: string | null;
}

/** A finished job's retro hand-off as a step carries it. */
export interface StepRetro {
  due: boolean;
  pending: number;
  size: number;
  ids: string[];
  model: string;
  because: string;
}

/** How far a local split's children got. */
export interface StepTracking {
  open: boolean;
  count: number;
  summary: string;
}

/** What every step says of its job. */
export interface StepBase {
  job: string | undefined;
  stage: string | undefined;
  round: number | undefined;
  specRound: number | undefined;
  jobDir: string;
  worktree: string | null | undefined;
}

/** The reviewers of a round, run side by side. */
export interface ReviewStep extends StepBase {
  kind: 'agents';
  parallel: true;
  tasks: NextTask[];
  continueRun: null;
  freshReason: null;
}

/** One agent stage's run: continued from an earlier run, or fresh (and why, when that needs saying). */
export interface AgentStep extends StepBase {
  kind: 'agents';
  parallel: false;
  tasks: [NextTask];
  continueRun: ContinueRun | null;
  freshReason: ResumeFallback | null;
}

/** A job.mjs command the orchestrator runs itself: a gate run again, or a merge waiting on the host's checks. */
export interface CommandStep extends StepBase {
  kind: 'command';
  command: { name: 'gate' | 'merge'; args: (string | undefined)[] };
  why: 'head-moved' | 'interrupted' | 'host-checks';
  hostChecks: HostChecks | null;
}

/** A job waiting on a person. */
export interface HumanStep extends StepBase {
  kind: 'human';
  waitingFor: string | null;
  reason: string | null;
}

/** A job with nothing left to run: perhaps a retro it owes, or a split whose children it tracks. */
export interface DoneStep extends StepBase {
  kind: 'done';
  retro: StepRetro | null;
  tracking: StepTracking | null;
}

/** What the orchestrator does next for a job, as nextStep gives it. */
export type NextStep = ReviewStep | AgentStep | CommandStep | HumanStep | DoneStep;

/** A reviewer as a job in review stores it. A stored reviewer with no model still gets its task (see modelOf). */
interface StoredReviewer {
  name: string;
  model?: unknown;
}

/** A job in review as nextStep reads it: a round, and its planned reviewers. */
interface ReviewStageJob extends ReviewJob {
  reviewers: StoredReviewer[];
}

/** Has a job in review the round and planned reviewer list nextStep reads? */
const isReviewStageJob = (job: Job): job is Job & ReviewStageJob => typeof job.round === 'number'
  && Array.isArray(job.reviewers) && job.reviewers.every((r: unknown) => isPlain(r) && typeof r.name === 'string');

/**
 * What the orchestrator does next for `job`, as data: `{ job, stage, round, specRound, jobDir, worktree, kind, ... }`
 * with the keys of its kind (`agents`, `command`, `human` or `done`). `facts` is `{ config, jobDir, now, batch,
 * localSplit }`: the retro batch (read only for a job whose learn is pending) and the local split status (for a split
 * job with tickets). renderNextStep turns it into the NEXT: prose; the headless orchestrator acts on it.
 */
export function nextStep(job: Job, facts: NextFacts): NextStep {
  const { config = DEFAULT_CONFIG, jobDir, now, batch, localSplit } = facts;
  const base: StepBase = { job: job.id, stage: job.stage, round: job.round, specRound: job.specRound, jobDir, worktree: job.worktree };
  const task = (agent: string, model: string, usageStage: string, followUp: FollowUp, reviewer: string | null = null, range: string | null = null): NextTask =>
    ({ agent, model, reviewer, range, usageStage, prompt: promptFor(job, jobDir, reviewer === null ? undefined : range, agent === CUSTOM_REVIEWER_AGENT ? reviewer : null), followUp });
  if (job.stage === 'review') {
    if (!isReviewStageJob(job)) throw new TypeError(`job ${job.id} is in review with no readable round or reviewer list`);
    const outcome = afterReviews(job, config);
    const pending = outcome.done ? [] : outcome.pending;
    const ranges = dig(job.panels, String(job.round), 'ranges');
    const tasks = roundReviewers(job).filter((r) => pending.includes(r.name)).map((r) =>
      // A reviewer stored with no model (a hand-edited job) is run on the medium reviewer model, so one such job does
      // not stop `queue` for every other job.
      task(reviewerAgent(r.name), typeof r.model === 'string' ? r.model : config.models.reviewer.medium, 'review', { command: 'verdict', args: [job.id, r.name], result: 'review' }, r.name, reviewRange(ranges, r.name)));
    return { ...base, kind: 'agents', parallel: true, tasks, continueRun: null, freshReason: null };
  }
  if (job.stage === 'gate') {
    const reopened = job.reopened;
    const why = isObject(reopened) && reopened.round === job.round && reopened.rule === 'head-moved' ? 'head-moved' : 'interrupted';
    return { ...base, kind: 'command', command: { name: 'gate', args: [job.id] }, why, hostChecks: null };
  }
  if (waitingOnChecks(job)) {
    const b = isObject(job.hostCheck) ? job.hostCheck.blockers : undefined;
    const blockers = Array.isArray(b) && b.length && b.every((x: unknown): x is string => typeof x === 'string') ? [...b] : null;
    return { ...base, kind: 'command', command: { name: 'merge', args: [job.id] }, why: 'host-checks', hostChecks: { blockers, until: hostWaitDeadline(dig(job.checksWait, 'since'), config) } };
  }
  const stage = job.stage;
  const entry = lookup(AGENT_STAGES, stage);
  if (entry !== undefined && stage !== undefined) {
    const [agent, slot, command] = entry;
    let continueRun: ContinueRun | null = null;
    let freshReason: ResumeFallback | null = null;
    if (stage === 'spec' || stage === 'build') {
      const d = resumeDecision(job, stage, { now, config: config.resume });
      if (d.resume) continueRun = { agentRun: d.agent, idleMinutes: Math.floor(d.idleMs / 60_000), contextTokens: d.contextTokens };
      else freshReason = d.reason;
    }
    const followUp = { command, args: [job.id], result: stage };
    return { ...base, kind: 'agents', parallel: false, tasks: [task(agent, config.models[slot], stage, followUp)], continueRun, freshReason };
  }
  if (job.stage === 'needs-human') return { ...base, kind: 'human', waitingFor: job.waitingFor ?? null, reason: job.blockedReason ?? null };
  const retro = job.learn === 'pending' && isPlain(batch)
    ? { due: batch.due, pending: batch.pending, size: batch.size, ids: batch.ids, model: config.models.approver, because: retroReason(job) }
    : null;
  const tracking = isPlain(localSplit) ? { open: localSplit.open, count: job.tickets?.length ?? 0, summary: localSplit.summary } : null;
  return { ...base, kind: 'done', retro, tracking };
}
