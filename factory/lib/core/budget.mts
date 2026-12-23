// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// Spending policy (E8.2): budgets per job (by intake type and risk) and per checkout per UTC day and month, in the
// unit budget.unit names: weighted tokens (the default, the same on any plan or provider) or USD at the price list's
// rates. Beside them, limits on agent runs, which every CLI can be measured on, even one that reports no tokens.
// job.mjs asks budgetHold before it hands a job its next agent stage, and instanceBudget before it starts a job. A job
// over a limit waits for a human (waitingFor 'budget'); approving it records a grant, which opens fresh limits counted
// from that moment. In USD, unpriced spend is charged at the highest rates the price list holds, never as nothing.
import { DEFAULT_CONFIG, RISKS } from './config/index.mts';
import { isObject, isOneOf, isPlain, lookup, own, timeOf } from './values.mts';
import { RATE_KINDS, priceRecord, validRates } from './pricing.mts';
import type { Risk } from './config-types.mts';
import type { Rates } from './pricing.mts';

// The stages whose next step is an agent run. gate is code; needs-human and the terminal stages run nothing.
const AGENT_STAGES = ['intake', 'decompose', 'design', 'spec', 'grill', 'acceptance', 'build', 'review', 'approve'];

const UNITS = ['tokens', 'usd'] as const;

/** A cap that is off when null. */
export type Cap = number | null;

/** Where an amount stands against its cap: no cap, under the warning line, over it, or at the cap. */
export type BudgetState = 'off' | 'ok' | 'warn' | 'stop';

/** The budget settings, each value checked, and what was wrong with the ones given. */
export interface BudgetSettings {
  /** `tokens` or `usd`, or the default's unit. */
  unit: string;
  warnAt: number;
  /** Caps for one job, by intake type or `default`, then by risk. `default` holds every risk. */
  job: { default: Partial<Record<Risk, Cap>>; [type: string]: Partial<Record<Risk, Cap>> };
  instance: { day: Cap; month: Cap };
  runs: { job: Cap; day: Cap };
  problems: string[];
}

/** What usage records charge in a budget unit, in all and by stage and model. */
export interface UsageCharge {
  spent: number;
  /** The part of `spent` that is estimated: charged at ceiling rates, or an unsplit number in tokens. */
  estimated: number;
  byStage: Record<string, number>;
  byModel: Record<string, number>;
}

/** Where one job stands against its limits, counted from its last grant. */
export interface JobBudget extends UsageCharge {
  state: BudgetState;
  spendState: BudgetState;
  unit: string;
  cap: Cap;
  windowSpent: number;
  runs: { count: number; cap: Cap; state: BudgetState };
  grants: number;
  problems: string[];
}

/** One period of a checkout's budget: what it spent (or how many agent runs) against its cap, and when it resets. */
export interface BudgetPeriod {
  state: BudgetState;
  cap: Cap;
  spent: number;
  /** The UTC day (YYYY-MM-DD) or month (YYYY-MM). */
  period: string;
  resetsAt: string;
}

/** Where this checkout stands for the UTC day and month. */
export interface InstanceBudget {
  unit: string;
  day: BudgetPeriod;
  month: BudgetPeriod;
  runs: BudgetPeriod;
  problems: string[];
  state: BudgetState;
}

/** A human's approval to go on: from `at` the job's limits count again from zero. */
export interface BudgetGrant {
  at: string;
  spent: number;
  unit: string;
}

const isCap = (v: unknown): v is Cap => v === null || (typeof v === 'number' && Number.isFinite(v) && v > 0);
const isRunCap = (v: unknown): v is Cap => v === null || (typeof v === 'number' && Number.isInteger(v) && v > 0);
// A field of a value read from job.json or the config: nothing when it is not an object.
const field = (o: unknown, key: string): unknown => (isObject(o) ? o[key] : undefined);

/**
 * What one token of each kind weighs against one fresh input token: the ratios every major price list shares, so a
 * weighted total compares work across plans without a price. A cache read re-reads context and weighs a twentieth;
 * cacheWrite holds cacheWrite1h, the part written for an hour.
 */
export const TOKEN_WEIGHTS: Rates = { input: 1, output: 5, cacheRead: 0.05, cacheWrite5m: 1.25, cacheWrite1h: 2 };

/** One usage record in weighted tokens. A record that holds one unsplit number counts it at weight 1. */
export function weightedTokens(r: unknown): number {
  if (!isPlain(r)) return 0;
  if (r.source !== 'transcript') return count(r.tokens);
  const oneHour = Math.min(count(r.cacheWrite1h), count(r.cacheWrite));
  return count(r.input) * TOKEN_WEIGHTS.input + count(r.output) * TOKEN_WEIGHTS.output + count(r.cacheRead) * TOKEN_WEIGHTS.cacheRead
    + (count(r.cacheWrite) - oneHour) * TOKEN_WEIGHTS.cacheWrite5m + oneHour * TOKEN_WEIGHTS.cacheWrite1h;
}

/** An amount in a budget unit, for a person: `~$12.40` or `3.2M weighted tokens`. */
export function budgetAmount(n: unknown, unit: unknown): string {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : 0;
  if (unit === 'usd') return `~$${v.toFixed(2)}`;
  const short = v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${Math.round(v / 1e3)}k` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : String(Math.round(v));
  return `${short} weighted tokens`;
}

/**
 * The budget settings, each value checked: a cap is a positive number or null (that cap is off), warnAt a fraction in
 * (0, 1]. A value of the wrong shape falls back to the default at the same path, and is named in `problems`.
 */
export function budgetSettings(cfg: unknown): BudgetSettings {
  const budget = field(cfg, 'budget');
  const given = isPlain(budget) ? budget : {};
  const base = DEFAULT_CONFIG.budget;
  const problems: string[] = [];
  const pick = <T, F>(value: unknown, fallback: F, path: string, ok: (v: unknown) => v is T): T | F => {
    if (value === undefined) return fallback;
    if (ok(value)) return value;
    const want = path === 'budget.warnAt' ? 'a fraction above 0 and at most 1' : path === 'budget.unit' ? 'tokens or usd' : path.startsWith('budget.runs.') ? 'a whole number above 0 or null' : 'a positive number or null';
    problems.push(`${path} is ${JSON.stringify(value)}, not ${want}; using ${JSON.stringify(fallback)}.`);
    return fallback;
  };
  const unit = pick(given.unit, base.unit, 'budget.unit', (v) => isOneOf(UNITS, v));
  const warnAt = pick(given.warnAt, base.warnAt, 'budget.warnAt', (v): v is number => typeof v === 'number' && v > 0 && v <= 1);
  // `default` is made here so the type knows it is there; the loop below fills it first, as own() would have made it.
  const job: BudgetSettings['job'] = { default: {} };
  const rows = isPlain(given.job) ? given.job : {};
  for (const type of new Set(['default', ...Object.keys(rows)])) {
    const cell = rows[type];
    const row = isPlain(cell) ? cell : {};
    const caps = own<Partial<Record<Risk, Cap>>>(job, type, () => ({}));
    for (const risk of RISKS) {
      const fallback = type === 'default' ? base.job.default[risk] : undefined;
      const value = pick(row[risk], fallback, `budget.job.${type}.${risk}`, isCap);
      if (value !== undefined) caps[risk] = value;
    }
  }
  const inst = isPlain(given.instance) ? given.instance : {};
  const instance = { day: pick(inst.day, base.instance.day, 'budget.instance.day', isCap), month: pick(inst.month, base.instance.month, 'budget.instance.month', isCap) };
  const r = isPlain(given.runs) ? given.runs : {};
  const runs = { job: pick(r.job, base.runs.job, 'budget.runs.job', isRunCap), day: pick(r.day, base.runs.day, 'budget.runs.day', isRunCap) };
  return { unit, warnAt, job, instance, runs, problems };
}

/** The highest rate of each token kind among the priced models: what unpriced spend is charged at. */
function ceilingRates(pricing: unknown): Rates {
  const models = [field(pricing, 'models'), DEFAULT_CONFIG.pricing.models].map((m: unknown) => (isPlain(m) ? Object.values(m).filter(validRates) : []))
    .find((list) => list.length) ?? [];
  const top = (k: keyof Rates): number => Math.max(0, ...models.map((e) => e[k]));
  return { input: top('input'), output: top('output'), cacheRead: top('cacheRead'), cacheWrite5m: top('cacheWrite5m'), cacheWrite1h: top('cacheWrite1h') };
}

const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);

/**
 * What usage records charge in `unit`: weighted tokens, or USD (a priced record at its model's rates, any other at the
 * ceiling rates, a legacy record's one number at the highest rate of all). Returns { spent, estimated, byStage,
 * byModel }; never null.
 */
export function chargeUsage(records: unknown, pricing: unknown, unit: unknown = 'usd'): UsageCharge {
  const ceiling = ceilingRates(pricing);
  const out: UsageCharge = { spent: 0, estimated: 0, byStage: {}, byModel: {} };
  for (const r of Array.isArray(records) ? records : []) {
    if (!isPlain(r)) continue;
    let cost: number;
    if (unit === 'tokens') {
      cost = weightedTokens(r);
      // In tokens, an unsplit number is an estimate too: its kinds are unknown.
      if (r.source !== 'transcript') out.estimated += cost;
    } else {
      const priced = priceRecord(r, pricing).cost;
      if (priced === null) {
        cost = r.source === 'transcript'
          ? (count(r.input) * ceiling.input + count(r.output) * ceiling.output + count(r.cacheRead) * ceiling.cacheRead + count(r.cacheWrite) * Math.max(ceiling.cacheWrite5m, ceiling.cacheWrite1h)) / 1e6
          : (count(r.tokens) * Math.max(...RATE_KINDS.map((k) => ceiling[k]))) / 1e6;
        out.estimated += cost;
      } else cost = priced;
    }
    out.spent += cost;
    for (const [into, key] of [[out.byStage, r.stage], [out.byModel, r.model]] as const) {
      const k = typeof key === 'string' && key ? key.slice(0, 40) : 'unknown';
      // Defined, not assigned: a stage or model named `__proto__` is an entry like any other (#549).
      Object.defineProperty(into, k, { value: (lookup(into, k) ?? 0) + cost, enumerable: true, writable: true, configurable: true });
    }
  }
  return out;
}

const stateOf = (spent: number, cap: Cap, warnAt: number): BudgetState => (cap === null ? 'off' : spent >= cap ? 'stop' : spent >= warnAt * cap ? 'warn' : 'ok');

/** The cap for a job: its type's row, then the default row, at its risk; before intake rated it, the row's highest cap. */
function jobCap(job: unknown, settings: BudgetSettings): Cap {
  const rows: Partial<Record<Risk, Cap>>[] = [lookup(settings.job, field(job, 'type')) ?? {}, settings.job.default];
  const risk = field(job, 'risk');
  if (isOneOf(RISKS, risk)) return rows.map((row) => row[risk]).find((v) => v !== undefined) ?? null;
  const caps = RISKS.map((k) => rows.map((row) => row[k]).find((v) => v !== undefined) ?? null);
  const set = caps.filter((c) => c !== null);
  return set.length < caps.length ? null : Math.max(...set);
}

/** The job's last valid grant: a human's approval to go on, which every limit counts from. */
function lastGrant(job: unknown): { grant: Record<string, unknown> | null; count: number } {
  const list = field(job, 'budgetGrants');
  const grants = (Array.isArray(list) ? list : []).filter((g): g is Record<string, unknown> => isPlain(g) && Number.isFinite(timeOf(g.at)));
  return { grant: grants.at(-1) ?? null, count: grants.length };
}

/** Agent runs: one per visit to an agent stage in the job's history, at or after `since` (ms). Any CLI is counted. */
function agentRuns(job: unknown, since = -Infinity): number {
  const history = field(job, 'history');
  return (Array.isArray(history) ? history : []).filter((h) => isOneOf(AGENT_STAGES, field(h, 'stage')) && timeOf(field(h, 'at')) >= since).length;
}

const RANK: readonly BudgetState[] = ['off', 'ok', 'warn', 'stop'];
const worst = (...states: BudgetState[]): BudgetState => states.reduce((a, b) => (RANK.indexOf(b) > RANK.indexOf(a) ? b : a), 'off');

/**
 * Where one job stands against its limits, counted from its last grant: what it charged in the budget unit since then
 * (records stamped after the grant; an unstamped one is older than any grant) and its agent runs since then.
 */
export function jobBudget(job: unknown, cfg: unknown): JobBudget {
  const settings = budgetSettings(cfg);
  const pricing = field(cfg, 'pricing');
  const list = field(job, 'usage');
  const usage: unknown[] = Array.isArray(list) ? list : [];
  const charge = chargeUsage(usage, pricing, settings.unit);
  const { grant, count: grants } = lastGrant(job);
  const since = grant ? timeOf(grant.at) : -Infinity;
  const windowSpent = grant ? chargeUsage(usage.filter((r) => timeOf(field(r, 'recordedAt')) >= since), pricing, settings.unit).spent : charge.spent;
  const cap = jobCap(job, settings);
  const runCount = agentRuns(job, since);
  const runs = { count: runCount, cap: settings.runs.job, state: stateOf(runCount, settings.runs.job, settings.warnAt) };
  const spendState = stateOf(windowSpent, cap, settings.warnAt);
  return { state: worst(spendState, runs.state), spendState, unit: settings.unit, cap, windowSpent, runs, grants, ...charge, problems: settings.problems };
}

/** Where this checkout stands for the UTC day and month holding `now`: every job's records by when each was recorded, and the day's agent runs. */
export function instanceBudget(jobs: unknown, cfg: unknown, now: number = Date.now()): InstanceBudget {
  const settings = budgetSettings(cfg);
  const at = new Date(now);
  const day = at.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const inDay: unknown[] = [];
  const inMonth: unknown[] = [];
  let runs = 0;
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const usage = field(job, 'usage');
    for (const r of Array.isArray(usage) ? usage : []) {
      const ms = timeOf(field(r, 'recordedAt'));
      if (!Number.isFinite(ms)) continue;
      const stamp = new Date(ms).toISOString();
      if (stamp.startsWith(month)) inMonth.push(r);
      if (stamp.startsWith(day)) inDay.push(r);
    }
    const history = field(job, 'history');
    for (const h of Array.isArray(history) ? history : []) {
      const ms = timeOf(field(h, 'at'));
      if (isOneOf(AGENT_STAGES, field(h, 'stage')) && Number.isFinite(ms) && new Date(ms).toISOString().startsWith(day)) runs++;
    }
  }
  const period = (records: unknown[], cap: Cap, name: string, resetsAt: string): BudgetPeriod => {
    const spent = chargeUsage(records, field(cfg, 'pricing'), settings.unit).spent;
    return { state: stateOf(spent, cap, settings.warnAt), cap, spent, period: name, resetsAt };
  };
  const nextDay = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1)).toISOString();
  const nextMonth = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)).toISOString();
  const dayPeriod = period(inDay, settings.instance.day, day, nextDay);
  const monthPeriod = period(inMonth, settings.instance.month, month, nextMonth);
  const runPeriod: BudgetPeriod = { state: stateOf(runs, settings.runs.day, settings.warnAt), cap: settings.runs.day, spent: runs, period: day, resetsAt: nextDay };
  return {
    unit: settings.unit,
    day: dayPeriod,
    month: monthPeriod,
    runs: runPeriod,
    problems: settings.problems,
    state: worst(dayPeriod.state, monthPeriod.state, runPeriod.state),
  };
}

/** Why no new job may start in this checkout, or null. */
export function instanceStop(budget: InstanceBudget | null | undefined): string | null {
  if (!budget) return null;
  const spent = (['day', 'month', 'runs'] as const).find((p) => budget[p]?.state === 'stop');
  if (!spent) return null;
  const p = budget[spent];
  if (spent === 'runs') return `This checkout ran ${p.spent} agent runs today, its limit of ${p.cap} (resets ${p.resetsAt}). No new job starts; raise budget.runs.day in factory/factory.config.json to start one now.`;
  return `The ${spent} budget of this checkout is spent: ${budgetAmount(p.spent, budget.unit)} of ${budgetAmount(p.cap, budget.unit).replace('~', '')} (resets ${p.resetsAt}). No new job starts; raise budget.instance.${spent} in factory/factory.config.json to start one now.`;
}

/**
 * null when the job may be handed its next step; otherwise { reason, budget }. Only a next agent run is held: not the
 * gate, not a review round already under way (a verdict of the round is in), not a merge waiting on the host's checks.
 */
export function budgetHold(job: unknown, cfg: unknown): { reason: string; budget: JobBudget } | null {
  if (!isObject(job) || !isOneOf(AGENT_STAGES, job.stage)) return null;
  const round = field(job.verdicts, String(job.round));
  if (job.stage === 'review' && Object.keys(isObject(round) ? round : {}).length) return null;
  if (job.stage === 'approve' && job.checksWait) return null;
  const budget = jobBudget(job, cfg);
  if (budget.state !== 'stop') return null;
  const amount = (n: number | null): string => budgetAmount(n, budget.unit);
  const parts = (o: Record<string, number>): string => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${amount(v)}`).join(', ');
  const kind = [isOneOf(RISKS, job.risk) ? `a ${job.risk}-risk` : 'an unrated', typeof job.type === 'string' ? job.type : ''].filter(Boolean).join(' ');
  const since = budget.grants ? 'since its last approval' : 'since the job started';
  const head = budget.spendState === 'stop'
    ? `Spending cap reached: ${amount(budget.windowSpent)} ${since} against the ${amount(budget.cap).replace('~', '')} cap for ${kind} job${budget.estimated > 0 ? ` (${amount(budget.estimated)} of it estimated)` : ''}; ${amount(budget.spent)} in all.`
    : `Agent run limit reached: ${budget.runs.count} runs ${since} against the limit of ${budget.runs.cap} for one job.`;
  return { reason: `${head} By stage: ${parts(budget.byStage)}. By model: ${parts(budget.byModel)}. Approve to give it fresh limits, or reject it.`, budget };
}

/** The grant a human's approval adds: from now on the job's limits count again from zero. `spent` is kept for the record. */
export function budgetGrant(job: unknown, cfg: unknown, now: number = Date.now()): BudgetGrant {
  const unit = budgetSettings(cfg).unit;
  return { at: new Date(now).toISOString(), spent: chargeUsage(field(job, 'usage'), field(cfg, 'pricing'), unit).spent, unit };
}
