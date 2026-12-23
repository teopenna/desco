// Part of factory/lib/core.mts, split by area: the commands area (#588), what the backlog planner of the job program
// decides (factory/cli/job/planner.mts, #385): the planning runs under .factory/plans as read, queue's planner key,
// and the plan and plan apply commands. Each command reads the runs, takes a lock, reads the tracker and writes, so it
// decides in phases, one function per phase. The planner's own rules are in ../planner.mts. Callers import from core.mts.
import { ticketRef } from '../base.mts';
import { decidePick, decidePlanner, pickState, planCandidates, readPlanRun, readRanking, renderBacklog, renderPickComment, renderPlan, renderPlannerHandoff } from '../planner.mts';
import { lookup } from '../values.mts';
import type { Config } from '../config-types.mts';
import type { PickDecision, PickOrder, PickState, PlanRun, PlannerConfig } from '../planner.mts';
import type { Job } from '../types.mts';
import type { FlagInput, Refusal } from './feedback.mts';

/** A planning run's folder name. */
const RUN_NAME = /^P[1-9][0-9]{0,5}$/;
const PLAN_USAGE = 'Usage: plan  |  plan apply <run, such as P1> [--no-setup]';
/** The largest ranking.json the planner reads, in bytes. */
const RANKING_MAX_BYTES = 262144;

/** The planner's settings and their problems, as plannerChoice reads them. */
export interface PlannerChoice {
  readonly planner: PlannerConfig;
  readonly problems: readonly string[];
}

/** A command that stops by throwing an Error with `message` (the job program prints it as it prints a refusal, after its finally blocks). */
export interface Thrown {
  readonly kind: 'throw';
  readonly message: string;
}

/** A ticket as openTickets lists it; every field as the tracker sent it. */
export interface PlannerTicket {
  readonly id: unknown;
  readonly title: unknown;
  readonly body: unknown;
  readonly labels: unknown;
  readonly url: unknown;
}

/** The open tickets as read: the list, or the one-line error the read failed with (trackerError). */
export type TicketsRead = { readonly ok: true; readonly value: readonly PlannerTicket[] } | { readonly ok: false; readonly err: string };

/** How a planner message names a run's hand-off: the job script (NEXT_CTX) and the config whose planner model runs it. */
export interface HandoffInput {
  readonly ctx: { readonly self: string };
  readonly cfg: Config;
}

const handoff = (id: string, input: HandoffInput): string => renderPlannerHandoff({ run: id, dir: `.factory/plans/${id}`, model: input.cfg.models.planner }, input.ctx);
const unreadableRun = (id: string): string => `Planning run ${id} has no readable plan.json; it is skipped.`;

// ---------------------------------------------------------------- the planning runs

/** The planning runs: the open run, the highest-numbered closed run, the ids whose plan.json cannot be read, the ids whose folder holds apply.lock, and the next id. */
export interface PlanRuns {
  readonly open: (PlanRun & { readonly id: string }) | null;
  readonly last: (PlanRun & { readonly id: string }) | null;
  readonly unreadable: readonly string[];
  readonly applying: readonly string[];
  readonly next: string;
}

/** The planning runs' folders among the entries of .factory/plans, in run order: folders named P<n>. */
export function planRunIds(entries: readonly { readonly name: string; readonly directory: boolean }[]): string[] {
  return entries.filter((d) => d.directory && RUN_NAME.test(d.name)).map((d) => d.name).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

/**
 * Decides what the planning runs are from each run folder, in run order (planRunIds): whether it holds apply.lock and
 * its plan.json's text (null when unreadable). The first open run is the open one; the last closed one is the last run.
 */
export function decidePlanRuns(runs: readonly { readonly id: string; readonly applyLock: boolean; readonly planText: string | null }[]): PlanRuns {
  const last = runs.at(-1);
  let open: (PlanRun & { id: string }) | null = null;
  let closed: (PlanRun & { id: string }) | null = null;
  const unreadable: string[] = [];
  const applying: string[] = [];
  for (const { id, applyLock, planText } of runs) {
    if (applyLock) applying.push(id);
    const run = readPlanRun(planText);
    if (!run) unreadable.push(id);
    else if (run.state === 'open') open ??= { ...run, id };
    else closed = { ...run, id };
  }
  return { open, last: closed, unreadable, applying, next: `P${last ? Number(last.id.slice(1)) + 1 : 1}` };
}

/** The planner's facts from one openTickets read: the current pick and the candidates. */
function plannerFacts(planner: PlannerConfig, jobs: readonly Job[], tickets: readonly PlannerTicket[], label: string) {
  return { pick: pickState({ jobs, tickets, label }), candidates: planCandidates({ tickets, jobs, planner, label }) };
}

// ---------------------------------------------------------------- queue's planner key

/** queue's `planner` key (null for none) and `plannerProblems`. */
export interface PlannerQueueKey {
  readonly key: unknown;
  readonly problems: readonly string[];
}

/** After the runs are read: queue's key now, or read the open issues first (and then decidePlannerQueueOffer). */
export type PlannerQueueRuns =
  | { readonly kind: 'done'; readonly result: PlannerQueueKey }
  | { readonly kind: 'read-tickets'; readonly runs: PlanRuns; readonly problems: readonly string[] };

/** What queue's planner key is decided from beside the planner's settings and the runs: the tracker, whether the queue is idle, and the hand-off's text. */
export interface PlannerQueueFacts extends HandoffInput {
  readonly trackerOn: boolean;
  readonly idle: boolean;
}

/** The facts queue's planner key is decided from once the runs are read: the runs, or the code .factory/plans failed to read with. */
export interface PlannerQueueInput extends PlannerQueueFacts {
  readonly runs: { readonly ok: true; readonly value: PlanRuns } | { readonly ok: false; readonly code: string };
}

/** queue's key for decidePlanner's action: the open run's hand-off, the open pick, the unchanged run, nothing eligible, or the offer to plan. */
function queueKey(action: string, runs: PlanRuns, pick: PickState | null, input: HandoffInput): unknown {
  // decidePlanner says run-open only with an open run, pick-open only with a pick, and unchanged only with a last run.
  const { open, last } = runs;
  const keys: Record<string, () => unknown> = {
    'run-open': () => (open ? { run: open.id, next: handoff(open.id, input) } : null),
    'pick-open': () => (pick ? { pick: { job: pick.job, issue: pick.issue, summary: pick.summary } } : null),
    unchanged: () => (last ? { unchanged: last.id } : null),
    'none-eligible': () => ({ eligible: 0 }),
    offer: () => ({ offer: `${input.ctx.self} plan` }),
  };
  const make = lookup(keys, action);
  return make ? make() : null;
}

const queueFacts = (choice: PlannerChoice, runs: PlanRuns, input: PlannerQueueFacts) => ({ planner: choice.planner, trackerOn: input.trackerOn, idle: input.idle, forced: false, run: runs.open?.id ?? null, last: runs.last });

/** Decides whether queue reads the planning runs at all: only with the planner on; off, its key is none and its problems the config's. */
export function decidePlannerQueueStart(choice: PlannerChoice): { readonly kind: 'done'; readonly result: PlannerQueueKey } | { readonly kind: 'read-runs' } {
  return choice.planner.enabled ? { kind: 'read-runs' } : { kind: 'done', result: { key: null, problems: choice.problems } };
}

/**
 * Decides queue's planner key from the runs: none when .factory/plans cannot be read (queue never fails on it), the
 * key for decidePlanner's action, or, when it offers a run, read the open issues first. The problems list the
 * unreadable runs, then the config's.
 */
export function decidePlannerQueueRuns(choice: PlannerChoice, input: PlannerQueueInput): PlannerQueueRuns {
  if (!input.runs.ok) return { kind: 'done', result: { key: null, problems: [`.factory/plans cannot be read (${input.runs.code}).`, ...choice.problems] } };
  const runs = input.runs.value;
  const problems = [...runs.unreadable.map(unreadableRun), ...choice.problems];
  const d = decidePlanner(queueFacts(choice, runs, input));
  if (d.action === 'offer') return { kind: 'read-tickets', runs, problems };
  return { kind: 'done', result: { key: queueKey(d.action, runs, null, input), problems } };
}

/** Decides queue's planner key once the open issues are read for an offer: a warning when they cannot be, else decidePlanner's action with the pick and the candidates. */
export function decidePlannerQueueOffer(choice: PlannerChoice, runs: PlanRuns, input: PlannerQueueFacts & { readonly problems: readonly string[]; readonly tickets: TicketsRead; readonly jobs: readonly Job[] }): PlannerQueueKey {
  const { problems } = input;
  if (!input.tickets.ok) return { key: { warning: `Could not read open issues: ${input.tickets.err}` }, problems };
  const read = plannerFacts(choice.planner, input.jobs, input.tickets.value, input.cfg.label);
  const d = decidePlanner({ ...queueFacts(choice, runs, input), pick: read.pick, key: read.candidates.key });
  return { key: queueKey(d.action, runs, read.pick, input), problems };
}

// ---------------------------------------------------------------- plan and plan apply

/** The plan command's words: open a run, apply run `run`, or a refusal. */
export type PlanCommand = Refusal | { readonly kind: 'start' } | { readonly kind: 'apply'; readonly run: string };

/** Decides what plan does from its words: `plan apply <run>` with a run name, bare `plan`, or the usage. */
export function decidePlanCommand(words: readonly string[]): PlanCommand {
  if (words[0] === 'apply') {
    const run = words[1];
    if (words.length !== 2 || run === undefined || !RUN_NAME.test(run)) return { kind: 'refuse', message: PLAN_USAGE };
    return { kind: 'apply', run };
  }
  if (words.length) return { kind: 'refuse', message: PLAN_USAGE };
  return { kind: 'start' };
}

/** A lock the planner could not create for a reason other than its being held: the path it tried and the error's code. */
export function planLockFailure(shown: string, code: string): string {
  return `Could not create ${shown} (${code}).`;
}

/** plan before its lock: a refusal, a stop after the problem lines, or take the lock (`busy` saying why it could not be taken). */
export type PlanStart =
  | Refusal
  | { readonly kind: 'stop'; readonly lines: readonly string[] }
  | { readonly kind: 'lock'; readonly lines: readonly string[]; readonly busy: string };

/**
 * Decides how plan starts: refused when the runs cannot be read; otherwise it says each unreadable run and config
 * problem, stops when the planner or the tracker is off, and else takes plan.lock. The runs are read only with the
 * planner on (null otherwise).
 */
export function decidePlanStart(choice: PlannerChoice, input: { readonly runs: { readonly ok: true; readonly value: PlanRuns } | { readonly ok: false; readonly code: string } | null; readonly trackerOn: boolean; readonly lockShown: string }): PlanStart {
  if (input.runs && !input.runs.ok) return { kind: 'refuse', message: `Could not read .factory/plans (${input.runs.code}).` };
  const runs = input.runs?.value ?? null;
  const lines = [...(runs?.unreadable ?? []).map(unreadableRun), ...choice.problems].map((line) => `Planner problem: ${line}`);
  const off = decidePlanner({ planner: choice.planner, trackerOn: input.trackerOn, forced: true });
  if (off.action === 'off') return { kind: 'stop', lines: [...lines, `Nothing to plan: ${off.why}.`] };
  return { kind: 'lock', lines, busy: `Planning run ${runs?.next} is being created by another command (${input.lockShown}). If none is running, delete that file and run plan again.` };
}

/** plan inside its lock, with the runs read again: stop with an error, say the open run, or read the open issues. */
export type PlanLocked = Thrown | { readonly kind: 'say'; readonly message: string } | { readonly kind: 'read-tickets' };

/** Decides what plan does once it holds the lock: stop while a run is being applied, show the open run, or go on to read the open issues. */
export function decidePlanLocked(runs: PlanRuns, input: HandoffInput): PlanLocked {
  const applying = runs.applying[0];
  if (applying) return { kind: 'throw', message: `Planning run ${applying} is being applied by another command (.factory/plans/${applying}/apply.lock). If none is running, delete that file and run plan again.` };
  if (runs.open) return { kind: 'say', message: `Planning run ${runs.open.id} is open.\n${handoff(runs.open.id, input)}` };
  return { kind: 'read-tickets' };
}

/** plan's run: stop with an error, nothing to plan, or create the run folder `id` with plan.json and backlog.md, built under a temporary name and renamed. */
export type PlanRunDecision =
  | Thrown
  | { readonly kind: 'say'; readonly message: string }
  | { readonly kind: 'create'; readonly id: string; readonly record: PlanRun; readonly backlog: string; readonly exists: string; readonly message: string };

/**
 * Decides whether plan opens a run once the open issues are read: an error when they cannot be, nothing to plan when
 * decidePlanner (forced) does not offer one, else run `runs.next` over the eligible candidates, with the backlog the
 * agent ranks (the roadmap issue's text when one is set). `jobs` is read only when the issues were.
 */
export function decidePlanRun(choice: PlannerChoice, runs: PlanRuns, input: HandoffInput & { readonly tickets: TicketsRead; readonly jobs: readonly Job[]; readonly createdAt: string }): PlanRunDecision {
  if (!input.tickets.ok) return { kind: 'throw', message: `Could not read open issues: ${input.tickets.err}` };
  const tickets = input.tickets.value;
  const { pick, candidates } = plannerFacts(choice.planner, input.jobs, tickets, input.cfg.label);
  const d = decidePlanner({ planner: choice.planner, trackerOn: true, idle: true, forced: true, run: null, pick, last: runs.last, key: candidates.key });
  if (d.action !== 'offer') return { kind: 'say', message: `Nothing to plan: ${d.why}.` };
  const id = runs.next;
  const roadmapIssue = choice.planner.roadmap;
  const road = roadmapIssue === null ? undefined : tickets.find((t) => t.id === roadmapIssue);
  const roadmap = roadmapIssue === null ? null : road ? { issue: roadmapIssue, title: road.title, body: road.body } : { issue: roadmapIssue, missing: true };
  return {
    kind: 'create', id,
    record: {
      version: 1, id, createdAt: input.createdAt, state: 'open', key: candidates.key,
      candidates: candidates.eligible.map(({ issue, tier }) => ({ issue, tier })), appliedAt: null, pick: null, job: null, why: null,
    },
    backlog: renderBacklog({ run: id, eligible: candidates.eligible, ineligible: candidates.ineligible, roadmap, priorityLabels: choice.planner.priorityLabels, maxBytes: choice.planner.maxBytes }),
    exists: `Planning run ${id} already exists. Run plan again.`,
    message: `Planning run ${id} started with ${candidates.eligible.length} candidates.\n${handoff(id, input)}`,
  };
}

/** Decides whether run `id`'s plan.json (its text, null when unreadable) is an open run plan apply can close, or the error it stops with. */
export function decideOpenRun(id: string, planText: string | null): Thrown | { readonly kind: 'open'; readonly run: PlanRun } {
  const run = readPlanRun(planText);
  if (!run) return { kind: 'throw', message: `Planning run ${id} has no readable plan.json.` };
  if (run.state !== 'open') return { kind: 'throw', message: `Planning run ${id} is already closed (${run.state}).` };
  return { kind: 'open', run };
}

/** plan apply before its lock: the run's error, a refusal, or take apply.lock (`busy` saying why it could not be taken). */
export type PlanApplyStart = Thrown | Refusal | { readonly kind: 'lock'; readonly busy: string };

/** Decides whether plan apply may start: the run must be open, and the planner and the tracker on; then it takes the run's apply.lock. */
export function decidePlanApplyStart(id: string, input: { readonly planText: string | null; readonly choice: PlannerChoice; readonly trackerOn: boolean; readonly lockShown: string }): PlanApplyStart {
  const open = decideOpenRun(id, input.planText);
  if (open.kind === 'throw') return open;
  if (!input.choice.planner.enabled) return { kind: 'refuse', message: `The planner is off (planner.enabled is false); planning run ${id} stays open.` };
  if (!input.trackerOn) return { kind: 'refuse', message: `The tracker is off; planning run ${id} stays open.` };
  return { kind: 'lock', busy: `Planning run ${id} is being applied by another command (${input.lockShown}). If none is running, delete that file and run plan apply again.` };
}

/** What stat says of ranking.json: missing, unreadable, or there (a regular file or not, and its size). */
export type RankingStat = { readonly kind: 'missing' } | { readonly kind: 'unreadable' } | { readonly kind: 'found'; readonly file: boolean; readonly size: number };

/** The agent's ranking.json: its text to give readRanking (null when missing), or the problem it has. */
export type RankingFile = { readonly kind: 'text'; readonly text: string | null } | { readonly kind: 'problem'; readonly problem: string };

/** Decides whether ranking.json is read: a missing one ranks nothing; one that cannot be statted, is not a regular file or is too large is a problem. */
export function decideRankingStat(stat: RankingStat): RankingFile | { readonly kind: 'read' } {
  if (stat.kind === 'missing') return { kind: 'text', text: null };
  if (stat.kind === 'unreadable') return { kind: 'problem', problem: 'ranking.json cannot be read.' };
  if (!stat.file || stat.size > RANKING_MAX_BYTES) return { kind: 'problem', problem: `ranking.json is larger than ${RANKING_MAX_BYTES} bytes or not a regular file.` };
  return { kind: 'read' };
}

/** Decides what a read of ranking.json gives: its text, or the problem that it cannot be read. */
export function decideRankingText(read: { readonly ok: true; readonly text: string } | { readonly ok: false }): RankingFile {
  return read.ok ? { kind: 'text', text: read.text } : { kind: 'problem', problem: 'ranking.json cannot be read.' };
}

/** How plan apply closes the run: plan.md's text, the closed plan.json, what to say (null when there is a pick), the decision, and the pick with the open issues it was read from (null for none). */
export interface PlanApplyClose {
  readonly plan: string;
  readonly record: PlanRun;
  readonly message: string | null;
  readonly decision: PickDecision;
  readonly pick: { readonly order: PickOrder; readonly tickets: readonly PlannerTicket[] } | null;
}

/** The facts plan apply closes a run from; the ranking, the local roots and the jobs are read only when the open issues were. */
export interface PlanApplyCloseInput {
  readonly id: string;
  readonly tickets: TicketsRead;
  readonly ranking: RankingFile;
  /** The local folders a ranking's reason may not name (localRoots). */
  readonly roots: readonly unknown[];
  readonly jobs: readonly Job[];
  readonly choice: PlannerChoice;
  readonly label: string;
  readonly appliedAt: string;
}

/**
 * Decides how plan apply closes an open run: code picks (decidePick) from the agent's ranking among the run's
 * candidates that are still eligible. When the open issues cannot be read, the run closes with no pick and no key, so
 * it never counts as the same candidates for the brake.
 */
export function decidePlanApplyClose(run: PlanRun, input: PlanApplyCloseInput): PlanApplyClose {
  const close = (decision: PickDecision, problems: readonly string[], tickets: readonly PlannerTicket[], over: Partial<PlanRun> = {}): PlanApplyClose => ({
    plan: renderPlan({ run: input.id, decision, problems }),
    record: { ...run, state: decision.pick ? 'picked' : 'none', appliedAt: input.appliedAt, pick: decision.pick?.issue ?? null, job: null, why: decision.why, ...over },
    message: decision.pick ? null : `Planning run ${input.id} closed with no pick: ${decision.why}.`,
    decision,
    pick: decision.pick ? { order: decision.pick, tickets } : null,
  });
  if (!input.tickets.ok) return close({ pick: null, order: [], why: `could not read open issues: ${input.tickets.err}` }, [], [], { key: null });
  const file = input.ranking;
  const { ranking, problems } = file.kind === 'problem' ? { ranking: [], problems: [file.problem] } : readRanking(file.text, input.roots);
  const inRun = new Set(run.candidates.map((c) => c.issue));
  const eligible = planCandidates({ tickets: input.tickets.value, jobs: input.jobs, planner: input.choice.planner, label: input.label }).eligible.filter((e) => inRun.has(e.issue));
  return close(decidePick({ eligible, ranking }), problems, input.tickets.value);
}

/** The job plan apply starts for its pick (create.mts's startJob input). */
export interface PickedStart {
  readonly issue: number;
  readonly url: unknown;
  readonly title: string | undefined;
  readonly issueText: string;
  readonly setup: boolean;
  readonly planned: null;
  readonly extra: { readonly pick: { readonly plan: string; readonly at: string; readonly autoPick: boolean } };
  readonly wait: { readonly waitingFor: string; readonly reason: string } | null;
}

/** plan apply after a pick: say it, then start its job, comment on the issue and label it; or the impossible pick not among the open issues (a TypeError). */
export interface PlanApplyPick {
  readonly message: string;
  readonly then:
    | { readonly kind: 'missing'; readonly message: string }
    | { readonly kind: 'start'; readonly start: PickedStart; readonly comment: string; readonly label: { readonly issue: number; readonly label: string } };
}

/**
 * Decides how plan apply starts its pick: the job for the picked issue, waiting for a person unless planner.autoPick,
 * the comment that tells the ticket, and the label that queues it.
 */
export function decidePlanApplyPick(id: string, pick: PickOrder, input: { readonly decision: PickDecision; readonly tickets: readonly PlannerTicket[]; readonly autoPick: boolean; readonly noSetup: FlagInput; readonly at: string; readonly cfg: Config }): PlanApplyPick {
  const { decision, autoPick } = input;
  const { issue } = pick;
  const message = `Planning run ${id} picked ${ticketRef(issue)}.${decision.why ? ` Code's rule: ${decision.why}.` : ''}`;
  const t = input.tickets.find((x) => x.id === issue);
  // decidePick picks only among the eligible tickets, read from these open issues.
  if (t === undefined) return { message, then: { kind: 'missing', message: `The pick ${ticketRef(issue)} is not among the open issues.` } };
  const url = t.url ?? null;
  return {
    message,
    then: {
      kind: 'start',
      start: {
        issue, url, title: typeof t.title === 'string' ? t.title : undefined, issueText: `# ${t.title}\n\n${url ? `${url}\n\n` : ''}${t.body || '(no description)'}`,
        setup: !input.noSetup, planned: null, extra: { pick: { plan: id, at: input.at, autoPick } },
        wait: autoPick ? null : { waitingFor: 'pick', reason: `Picked by planning run ${id}. Approve to start it, or reject to drop it.` },
      },
      comment: renderPickComment({ run: id, pick, total: decision.order.length, autoPick, why: decision.why, prefix: input.cfg.tracker.commandPrefix }),
      label: { issue, label: input.cfg.label },
    },
  };
}
