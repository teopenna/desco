// The dashboard's decisions: the executive summary it shows first, and the settings a person may change from it.
// Pure: the server (factory/dashboard/server.mjs) reads the jobs and the config file and writes the file back.
import { budgetSettings, chargeUsage, instanceBudget } from './budget.mts';
import { DEFAULT_CONFIG } from './config/index.mts';
import { RECORDS_DEFAULTS } from './records.mts';
import { isObject, isOneOf, isPlain, ownField, timeOf } from './values.mts';
import type { InstanceBudget, UsageCharge } from './budget.mts';

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const ACTIVE = ['intake', 'decompose', 'design', 'spec', 'grill', 'acceptance', 'build', 'gate', 'review', 'approve'];

const plain = isPlain;
const time = timeOf;
const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  const hi = s[mid] ?? 0;
  return s.length % 2 ? hi : ((s[mid - 1] ?? 0) + hi) / 2;
};
// A field of a value read from job.json or the config: nothing when it is not an object.
const field = (o: unknown, key: string): unknown => (isObject(o) ? o[key] : undefined);

/** A job as job.json holds it, read without trusting its shape. */
type JobRecord = Record<string, unknown>;

/** When a job entered `stage` for the last time, in ms, or NaN. */
function enteredAt(job: JobRecord, stage: string): number {
  const h: unknown[] = Array.isArray(job.history) ? job.history : [];
  for (let i = h.length - 1; i >= 0; i--) if (field(h[i], 'stage') === stage) return time(field(h[i], 'at'));
  return NaN;
}

/** The Monday 00:00 UTC that starts the week holding `ms`. */
const weekStart = (ms: number): number => {
  const d = new Date(ms);
  const day = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
};

/** One window's outcomes, and what it spent. Rates are null when there is nothing to divide by. */
export interface SummaryWindow {
  merged: number;
  rejected: number;
  successRate: number | null;
  autonomy: number | null;
  firstPass: number | null;
  cycleMs: number | null;
  costPerMerge: number | null;
  spend: number;
}

/** One of the twelve weeks of trend: the Monday it starts on (YYYY-MM-DD) and what happened in it. */
export interface SummaryWeek {
  week: string;
  started: number;
  merged: number;
  rejected: number;
  spend: number;
}

/** A job waiting on a person. Its id, title, waitingFor and reason are as job.json holds them. */
export interface AttentionItem {
  id: unknown;
  title: unknown;
  waitingFor: unknown;
  reason: unknown;
  since: string | null;
  ageMs: number | null;
}

/** A recent merge. */
export interface RecentMerge {
  id: unknown;
  title: unknown;
  at: string;
  mergedBy: unknown;
  cost: number;
  pr: string | null;
}

/** The dashboard's executive summary. */
export interface DashboardSummary {
  unit: string;
  days: number;
  current: SummaryWindow;
  previous: SummaryWindow;
  weeks: SummaryWeek[];
  attention: AttentionItem[];
  inFlight: Record<string, number>;
  active: number;
  recent: RecentMerge[];
  totals: { jobs: number; merged: number; spend: number; estimated: number };
  spendBy: { stage: UsageCharge['byStage']; model: UsageCharge['byModel'] };
  jobSpend: Record<string, number>;
  budget: InstanceBudget;
}

/**
 * The executive summary of every job: what shipped in the last `days` days against the `days` before them, how often
 * a job succeeds and merges without a person, how long one takes, what it costs, what waits on a person, and twelve
 * weeks of trend. Spend is in the budget unit (weighted tokens or USD) and charged as the spending caps charge it
 * (chargeUsage), so the two never disagree; `spendBy` and `jobSpend` break it down by stage, model and job. Never throws
 * on a malformed job: it is counted where it can be and skipped where it cannot.
 */
export function dashboardSummary(jobs: unknown, cfg: unknown, now: number = Date.now(), days: number = 30): DashboardSummary {
  const list: JobRecord[] = (Array.isArray(jobs) ? jobs : []).filter(plain);
  const span = days * DAY;
  const pricing = field(cfg, 'pricing');
  const unit = budgetSettings(cfg).unit;
  const charge = (records: unknown[]): UsageCharge => chargeUsage(records, pricing, unit);
  const cost = (job: JobRecord): number => charge(Array.isArray(job.usage) ? job.usage : []).spent;

  // One window's outcomes: merges, rejections, the share merged without a person, and the time from creation to merge.
  const windowOf = (from: number, to: number): Omit<SummaryWindow, 'spend'> => {
    const merged = list.filter((j) => j.stage === 'merged' && enteredAt(j, 'merged') >= from && enteredAt(j, 'merged') < to);
    const rejected = list.filter((j) => j.stage === 'rejected' && enteredAt(j, 'rejected') >= from && enteredAt(j, 'rejected') < to);
    const cycle = merged.map((j) => enteredAt(j, 'merged') - time(j.createdAt)).filter((ms) => Number.isFinite(ms) && ms >= 0);
    const costs = merged.map(cost);
    return {
      merged: merged.length,
      rejected: rejected.length,
      successRate: merged.length + rejected.length ? merged.length / (merged.length + rejected.length) : null,
      autonomy: merged.length ? merged.filter((j) => j.mergedBy !== 'human').length / merged.length : null,
      // Number() reads a round as `<=` reads one, so a round of any kind compares as it always has.
      firstPass: merged.length ? merged.filter((j) => Number(j.round ?? 1) <= 1 && !j.gateFailures).length / merged.length : null,
      cycleMs: median(cycle),
      costPerMerge: median(costs),
    };
  };

  // Spend in each window by when it was recorded, as the day and month caps count it.
  const records = list.flatMap((j) => (Array.isArray(j.usage) ? j.usage : []).filter(plain));
  const spendBetween = (from: number, to: number): number => charge(records.filter((r) => time(r.recordedAt) >= from && time(r.recordedAt) < to)).spent;
  const current: SummaryWindow = { ...windowOf(now - span, now), spend: spendBetween(now - span, now) };
  const previous: SummaryWindow = { ...windowOf(now - 2 * span, now - span), spend: spendBetween(now - 2 * span, now - span) };

  // Twelve whole weeks, the current one last.
  const first = weekStart(now) - 11 * WEEK;
  const weeks: SummaryWeek[] = Array.from({ length: 12 }, (_, i) => ({ week: new Date(first + i * WEEK).toISOString().slice(0, 10), started: 0, merged: 0, rejected: 0, spend: 0 }));
  const slot = (ms: number): number => (Number.isFinite(ms) && ms >= first ? Math.floor((ms - first) / WEEK) : -1);
  for (const j of list) {
    const started = weeks[slot(time(j.createdAt))];
    if (started) started.started++;
    for (const end of ['merged', 'rejected'] as const) {
      const ended = j.stage === end ? weeks[slot(enteredAt(j, end))] : undefined;
      if (ended) ended[end]++;
    }
  }
  const byWeek: JobRecord[][] = Array.from({ length: 12 }, () => []);
  for (const r of records) byWeek[slot(time(r.recordedAt))]?.push(r);
  weeks.forEach((w, i) => { w.spend = charge(byWeek[i] ?? []).spent; });

  // What waits on a person, the longest wait first.
  const attention = list.filter((j) => j.stage === 'needs-human').map((j): AttentionItem => {
    const since = enteredAt(j, 'needs-human');
    return { id: j.id, title: j.title, waitingFor: j.waitingFor ?? null, reason: j.blockedReason ?? null, since: Number.isFinite(since) ? new Date(since).toISOString() : null, ageMs: Number.isFinite(since) ? Math.max(0, now - since) : null };
  }).sort((a, b) => (b.ageMs ?? -1) - (a.ageMs ?? -1));

  const inFlight = Object.fromEntries(ACTIVE.map((s) => [s, list.filter((j) => j.stage === s).length]));
  const recent = list.filter((j) => j.stage === 'merged' && Number.isFinite(enteredAt(j, 'merged')))
    .sort((a, b) => enteredAt(b, 'merged') - enteredAt(a, 'merged')).slice(0, 8)
    .map((j): RecentMerge => { const url = field(j.pr, 'url'); return { id: j.id, title: j.title, at: new Date(enteredAt(j, 'merged')).toISOString(), mergedBy: j.mergedBy ?? null, cost: cost(j), pr: typeof url === 'string' ? url : null }; });

  const all = charge(records);
  return {
    unit,
    days,
    current,
    previous,
    weeks,
    attention,
    inFlight,
    active: ACTIVE.reduce((n, s) => n + (inFlight[s] ?? 0), 0),
    recent,
    totals: { jobs: list.length, merged: list.filter((j) => j.stage === 'merged').length, spend: all.spent, estimated: all.estimated },
    spendBy: { stage: all.byStage, model: all.byModel },
    jobSpend: Object.fromEntries(list.filter((j) => typeof j.id === 'string').map((j) => [j.id, cost(j)])),
    budget: instanceBudget(list, cfg, now),
  };
}

// ---------------------------------------------------------------- settings a person may change from the dashboard

const MODELS = ['fable', 'opus', 'sonnet', 'haiku'];
const RISK_LEVELS = ['low', 'medium', 'high'];

/** What every setting of the form names: where it sits in the config, how it is shown, and whether null turns it off. */
interface SettingBase {
  group: string;
  /** Its path in the config, keys joined by dots. */
  path: string;
  label: string;
  help: string;
  nullable?: boolean;
}

/** A setting of the dashboard's form, by kind. An amount is in budget.unit. */
export type DashboardSetting =
  | (SettingBase & { kind: 'int' | 'number' | 'amount'; min?: number; max?: number; step?: number })
  | (SettingBase & { kind: 'select' | 'model'; options: string[] })
  | (SettingBase & { kind: 'list'; options?: string[] })
  | (SettingBase & { kind: 'bool' | 'text' });

/**
 * The settings the dashboard's form edits, by group. Each names its path in the config, its kind (int, number, amount,
 * bool, select, model, text or list; an amount is in budget.unit), its bounds and one line of help. Everything
 * else is edited as JSON on the same page.
 * `nullable` settings take null for "off".
 */
export const DASHBOARD_SETTINGS: DashboardSetting[] = [
  { group: 'Throughput', path: 'concurrency', label: 'Jobs at once', kind: 'int', min: 1, max: 20, help: 'How many jobs run at the same time.' },
  { group: 'Throughput', path: 'maxRounds', label: 'Review rounds', kind: 'int', min: 1, max: 10, help: 'Rounds of review rework before a job goes to a person.' },
  { group: 'Throughput', path: 'maxGateFailures', label: 'Gate failures', kind: 'int', min: 1, max: 20, help: 'Failed gate runs before a job goes to a person.' },
  { group: 'Throughput', path: 'maxSpecRounds', label: 'Spec rounds', kind: 'int', min: 1, max: 10, help: 'Spec check rounds before the spec goes to a person.' },
  { group: 'Throughput', path: 'maxAutoAnswers', label: 'Answers taken on its own', kind: 'int', min: 0, max: 20, help: 'Spec questions the factory may answer with the recommended option.' },
  { group: 'Throughput', path: 'hostWaitMinutes', label: 'Wait for host checks (min)', kind: 'int', min: 1, max: 1440, help: 'How long a merge waits for the host\'s checks.' },
  { group: 'Quality gates', path: 'specReview', label: 'Spec check', kind: 'bool', help: 'Check every spec for gaps before building.' },
  { group: 'Quality gates', path: 'planReview', label: 'Plan review by a person', kind: 'select', options: ['always', 'high-pain', 'never'], help: 'When a person approves the plan before the build.' },
  { group: 'Quality gates', path: 'slop.mode', label: 'Slop scan', kind: 'select', options: ['fail', 'warn'], help: 'Whether a slop finding fails the gate or only warns.' },
  { group: 'Quality gates', path: 'slop.maxDiffLines', label: 'Diff size target (lines)', kind: 'int', min: 50, max: 10000, help: 'A larger diff is flagged; twice this is the hard limit.' },
  { group: 'Quality gates', path: 'slop.maxNewFileLines', label: 'New file size (lines)', kind: 'int', min: 50, max: 10000, help: 'The largest new file the gate allows.' },
  { group: 'Approval', path: 'approval.autoMerge', label: 'Merge without a person', kind: 'bool', help: 'Let the approver merge jobs no rule escalates.' },
  { group: 'Approval', path: 'approval.mergeMethod', label: 'Merge method', kind: 'select', options: ['squash', 'merge', 'rebase'], help: 'How pull requests are merged.' },
  { group: 'Approval', path: 'approval.auditRate', label: 'Audit share', kind: 'number', min: 0, max: 1, step: 0.05, help: 'Share of mergeable jobs sent to a person at random (0 to 1).' },
  { group: 'Approval', path: 'approval.escalateRisk', label: 'Escalate risk', kind: 'list', options: RISK_LEVELS, help: 'Risk levels that always go to a person.' },
  { group: 'Approval', path: 'approval.escalatePaths', label: 'Escalate paths', kind: 'list', help: 'Globs whose changes always go to a person, one per line.' },
  { group: 'Spending', path: 'budget.unit', label: 'Measure spend in', kind: 'select', options: ['tokens', 'usd'], help: 'tokens: weighted tokens, the same on any plan. usd: list prices.' },
  { group: 'Spending', path: 'budget.job.default.low', label: 'Cap per low-risk job', kind: 'amount', nullable: true, help: 'In the unit above. Empty is no cap.' },
  { group: 'Spending', path: 'budget.job.default.medium', label: 'Cap per medium-risk job', kind: 'amount', nullable: true, help: 'In the unit above. Empty is no cap.' },
  { group: 'Spending', path: 'budget.job.default.high', label: 'Cap per high-risk job', kind: 'amount', nullable: true, help: 'In the unit above. Empty is no cap.' },
  { group: 'Spending', path: 'budget.instance.day', label: 'Budget per day', kind: 'amount', nullable: true, help: 'No new job starts once the UTC day\'s spend reaches it.' },
  { group: 'Spending', path: 'budget.instance.month', label: 'Budget per month', kind: 'amount', nullable: true, help: 'No new job starts once the month\'s spend reaches it.' },
  { group: 'Spending', path: 'budget.runs.job', label: 'Agent runs per job', kind: 'int', min: 1, max: 1000, nullable: true, help: 'Counted for every CLI, even one that reports no tokens.' },
  { group: 'Spending', path: 'budget.runs.day', label: 'Agent runs per day', kind: 'int', min: 1, max: 100000, nullable: true, help: 'No new job starts once today\'s runs reach it.' },
  { group: 'Spending', path: 'budget.warnAt', label: 'Warn at share', kind: 'number', min: 0.1, max: 1, step: 0.05, help: 'The share of a cap at which it shows as a warning.' },
  ...['intake', 'design', 'spec', 'grill', 'builder', 'approver'].map((stage): DashboardSetting => ({ group: 'Models', path: `models.${stage}`, label: stage === 'grill' ? 'Spec check' : stage.slice(0, 1).toUpperCase() + stage.slice(1), kind: 'model', options: MODELS, help: 'Model alias or full model id.' })),
  ...RISK_LEVELS.map((risk): DashboardSetting => ({ group: 'Models', path: `models.reviewer.${risk}`, label: `Reviewers, ${risk} risk`, kind: 'model', options: MODELS, help: 'Model alias or full model id.' })),
  { group: 'Records', path: 'records.enabled', label: 'Publish job records', kind: 'bool', help: 'Push each job\'s record to the records branch.' },
  { group: 'Records', path: 'records.branch', label: 'Records branch', kind: 'text', help: 'The branch job records are pushed to.' },
];

const DEFAULTS = { ...DEFAULT_CONFIG, records: RECORDS_DEFAULTS };
// Top-level keys the factory reads that DEFAULT_CONFIG does not hold: each has its own defaults where it is read.
export const CONFIG_KEYS_BEYOND_DEFAULTS = ['azure', 'coordinator', 'deploy', 'modelEvidence', 'records', 'release', 'serve', 'team'];
const read = (obj: unknown, path: string): unknown => path.split('.').reduce<unknown>(ownField, obj);

/** The value a setting has with `cfg` over the defaults. */
export const settingValue = (cfg: unknown, path: string): unknown => { const own = read(cfg, path); return own === undefined ? read(DEFAULTS, path) : own; };

/** Why `value` cannot be stored for `setting`, or null. */
function valueProblem(s: DashboardSetting, value: unknown): string | null {
  const { label } = s;
  if (value === null) return s.nullable ? null : `${label} cannot be empty.`;
  switch (s.kind) {
    case 'int':
    case 'number':
    case 'amount': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${s.label} must be a number.`;
      if (s.kind === 'int' && !Number.isInteger(value)) return `${s.label} must be a whole number.`;
      if (s.kind === 'amount' && value <= 0) return `${s.label} must be above 0, or empty for no cap.`;
      if ((s.min !== undefined && value < s.min) || (s.max !== undefined && value > s.max)) return `${s.label} must be from ${s.min} to ${s.max}.`;
      return null;
    }
    case 'bool': return typeof value === 'boolean' ? null : `${s.label} must be on or off.`;
    case 'select': return isOneOf(s.options, value) ? null : `${s.label} must be one of ${s.options.join(', ')}.`;
    case 'model':
    case 'text': return typeof value === 'string' && /^[A-Za-z0-9][\w./-]{0,99}$/.test(value) ? null : `${s.label} must be a short name of letters, digits, dots, dashes or slashes.`;
    case 'list': {
      const entries: unknown[] = Array.isArray(value) ? value : [];
      if (!Array.isArray(value) || entries.length > 100 || !entries.every((v) => typeof v === 'string' && v.trim() && v.length <= 200)) return `${s.label} must be a list of short entries.`;
      const { options } = s;
      if (options && !entries.every((v) => isOneOf(options, v))) return `${s.label} may hold only ${options.join(', ')}.`;
      return null;
    }
    default: return `${label} has an unknown kind.`;
  }
}

/** Every reason a project config may not be saved: not an object, a key the factory does not know, or a form setting of the wrong shape. */
export function settingsProblems(cfg: unknown): string[] {
  if (!plain(cfg)) return ['The config must be a JSON object.'];
  const problems = Object.keys(cfg).filter((k) => !Object.hasOwn(DEFAULTS, k) && !CONFIG_KEYS_BEYOND_DEFAULTS.includes(k) && !k.startsWith('$')).map((k) => `Unknown setting "${k}".`);
  for (const s of DASHBOARD_SETTINGS) {
    const own = read(cfg, s.path);
    if (own !== undefined) { const p = valueProblem(s, own); if (p) problems.push(p); }
  }
  return problems;
}

/**
 * The project config with the form's `changes` ({ <path>: value }) applied: `{ cfg, problems }`. Only paths in
 * DASHBOARD_SETTINGS are accepted. A value equal to the default is still written, so the file says what the person chose.
 */
export function applySettings(cfg: unknown, changes: unknown): { cfg: unknown; problems: string[] } {
  if (!plain(cfg) || !plain(changes)) return { cfg, problems: ['Nothing to apply.'] };
  const out = structuredClone(cfg);
  const problems: string[] = [];
  for (const [path, value] of Object.entries(changes)) {
    const s = DASHBOARD_SETTINGS.find((x) => x.path === path);
    if (!s) { problems.push(`"${path}" cannot be changed from the form.`); continue; }
    const p = valueProblem(s, value);
    if (p) { problems.push(p); continue; }
    const keys = path.split('.');
    // split gives at least one key, so the last is always there.
    const last = keys.pop() ?? path;
    let o = out;
    for (const k of keys) {
      const next = o[k];
      if (plain(next)) o = next;
      else { const made: Record<string, unknown> = {}; o[k] = made; o = made; }
    }
    o[last] = value;
  }
  return { cfg: out, problems };
}

/**
 * JSON for the config file: an object or array goes on one line when that line fits in `width` columns at its
 * indent, otherwise one entry per line. The same text for the same value, so a saved change shows as a small diff.
 */
export function formatConfig(value: unknown, width: number = 100): string {
  // One line, spaced as `{ "a": 1, "b": [1, 2] }`, built from the parts so string contents are never touched.
  const flat = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(flat).join(', ')}]`;
    if (!plain(v)) return JSON.stringify(v);
    const parts = Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${flat(x)}`);
    return parts.length ? `{ ${parts.join(', ')} }` : '{}';
  };
  // `used` is how many columns the line already holds before this value starts.
  const fit = (v: unknown, indent: string, used: number): string => {
    const one = flat(v);
    if (!v || typeof v !== 'object' || used + one.length <= width || !Object.keys(v).length) return one;
    const inner = `${indent}  `;
    const list: unknown[] | null = Array.isArray(v) ? v : null;
    const rows = list
      ? list.map((x) => inner + fit(x, inner, inner.length))
      : Object.entries(v).map(([k, x]) => { const head = `${inner}${JSON.stringify(k)}: `; return head + fit(x, inner, head.length); });
    const [open, close] = list ? ['[', ']'] : ['{', '}'];
    return `${open}\n${rows.join(',\n')}\n${indent}${close}`;
  };
  return `${fit(value, '', 0)}\n`;
}
