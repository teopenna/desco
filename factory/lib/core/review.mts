// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import type { Config } from './config-types.mts';
import type { PanelJob, StallRule } from './review-loop.mts';
import { DEFAULT_CONFIG } from './config/index.mts';
import {
  charterFiles,
  matchesAny,
} from './paths.mts';
import { sizeBudgetReason } from './spend/index.mts';
import { dig, filled, isObject, isPlain, isWhole, readable, under } from './values.mts';
import { hashFraction } from './base.mts';
import { cleanText } from './markdown.mts';
import { decideLoopStall, renderLoopStall, roundReviewers } from './review-loop.mts';

/** How many rounds a job has used against each cap; NaN for both when they cannot be read. */
export interface RoundsUsed {
  review: number;
  base: number;
}

/**
 * How many of the job's rounds count against each cap. A round opened by a base conflict at merge time counts
 * against maxBaseRounds; every other round (the first, a review rework, a head move, a failed gate on the merged
 * head, a human resume) counts against maxRounds. A job created before job.baseRounds existed counts it as 0.
 * Pure; never throws. A round or count that cannot be read gives NaN for both, so every cap comparison fails closed.
 */
export function roundsUsed(job: unknown): RoundsUsed {
  const unreadable = { review: NaN, base: NaN };
  if (!isObject(job) || !isWhole(job.round) || job.round < 1) return unreadable;
  const round = job.round;
  const base = job.baseRounds === undefined ? 0 : job.baseRounds;
  if (!isWhole(base) || base < 0 || base > round - 1) return unreadable;
  return { review: round - base, base };
}

/** One reviewer's recorded verdict in a round, as job.json holds it under `verdicts`. */
export interface ReviewVerdict {
  verdict?: unknown;
  commit?: unknown;
  repeated?: unknown;
  [field: string]: unknown;
}

/** What afterReviews reads of a job: its round, its reviewers and panels, the verdicts and the earlier failed rounds. */
export interface ReviewJob extends PanelJob<{ name: string }> {
  round: number;
  verdicts?: Readonly<Record<string, Readonly<Record<string, ReviewVerdict | undefined>> | undefined>>;
  reviewSignatures?: unknown;
  baseRounds?: unknown;
}

/** A failed review round, as the stall brake records it (a LoopRecord; see review-loop.mts). */
export interface ReviewRecord {
  round: number;
  checked: string | null;
  failure: string;
  repeated: string[];
  failed: string[];
}

/** Where afterReviews sends the job. */
export type ReviewOutcome =
  | { done: false; pending: string[] }
  | { done: true; stage: 'approve'; failed: string[] }
  | { done: true; stage: 'build'; failed: string[]; round: number; record: ReviewRecord }
  | { done: true; stage: 'needs-human'; failed: string[]; reason: string; stall?: { rules: StallRule[] }; record: ReviewRecord };

/** Once every reviewer in the round has reported: where does the job go? */
export function afterReviews(job: ReviewJob, cfg: Pick<Config, 'maxRounds'> = DEFAULT_CONFIG): ReviewOutcome {
  const round = job.round;
  const verdicts = (job.verdicts && job.verdicts[round]) || {};
  const names = roundReviewers(job).map((r) => r.name);
  const pending = names.filter((n) => !verdicts[n]);
  if (pending.length) return { done: false, pending };
  // Every name has a verdict here (none is pending), so `?.` never short-circuits.
  const failed = names.filter((n) => verdicts[n]?.verdict === 'fail');
  if (!failed.length) return { done: true, stage: 'approve', failed };
  const commits = Object.values(verdicts).map((v) => v?.commit);
  const first = commits[0];
  const checked = filled(first) && commits.every((c) => c === first) ? first : null;
  const marked = (n: string): number[] => {
    const repeated = verdicts[n]?.repeated;
    return (Array.isArray(repeated) ? repeated : []).filter((k: unknown): k is number => typeof k === 'number' && Number.isSafeInteger(k) && k >= 1);
  };
  const record: ReviewRecord = { round, checked, failure: '', repeated: failed.flatMap((n) => marked(n).map((k) => `${n} finding ${k}`)), failed };
  // The stall brake comes before the round cap: a round that repeats the last failed one goes to a human now.
  const { stall, rules } = decideLoopStall(job.reviewSignatures, record);
  if (stall) {
    // A stall needs a last record, so reviewSignatures is a list here.
    const last = Array.isArray(job.reviewSignatures) ? job.reviewSignatures.at(-1) : undefined;
    const reason = renderLoopStall('review', record, last, rules, failed.map((n) => `review-${round}-${n}.md`));
    return { done: true, stage: 'needs-human', failed, reason, stall: { rules }, record };
  }
  const { review } = roundsUsed(job);
  if (under(review, cfg.maxRounds)) return { done: true, stage: 'build', failed, round: round + 1, record };
  const reason = readable(review, cfg.maxRounds)
    ? `Still failing review after ${review} review rounds (round ${round}): ${failed.join(', ')}`
    : `Still failing review at round ${round}, and the review round cap (maxRounds) or the job's count of base-conflict rounds cannot be read: ${failed.join(', ')}`;
  return { done: true, stage: 'needs-human', failed, reason, record };
}

/**
 * One approval reason per check the gate skipped, with the number of tests its replacement ran. A record with no
 * `skipped` (an old one) gives none; one that cannot be read gives one reason. Never throws.
 */
function skipReasons(gate: unknown): string[] {
  if (!isObject(gate) || gate.skipped === undefined) return [];
  const { skipped } = gate;
  if (!Array.isArray(skipped)) return ["The gate's record of skipped checks cannot be read, so a skipped check may be hidden"];
  const ran = Array.isArray(gate.checks) ? gate.checks.filter(isPlain) : [];
  return skipped.map((e: unknown) => {
    const s = isPlain(e) ? e : {};
    const by = typeof s.replacedBy === 'string' ? ran.find((c) => c.set === 'job' && c.cmd === s.replacedBy) : undefined;
    const tests = dig(by, 'tests', 'tests');
    const n = typeof tests === 'number' && Number.isSafeInteger(tests) ? tests : '?';
    return `The gate skipped main's check \`${cleanText(s.cmd)}\`: this job's config replaced it with \`${cleanText(s.replacedBy)}\`, which ran ${n} ${n === 1 ? 'test' : 'tests'}`;
  });
}

/** Why a clean, green base re-check needs a human: it skipped a check the approved record did not. null when it did not. */
export function newSkipReason(skipped: unknown, job: unknown): string | null {
  if (skipped === undefined) return null;
  const why = (what: string): string => `The base branch moved, and ${what}, so a human must approve the merge.`;
  if (!Array.isArray(skipped)) return why("the gate's record of skipped checks on the merged head cannot be read");
  const approvedList = dig(job, 'lastGate', 'skipped');
  const approved = new Set((Array.isArray(approvedList) ? approvedList : []).filter(isPlain).map((e) => e.cmd).filter((c): c is string => typeof c === 'string'));
  const fresh = skipped.filter((e: unknown) => !isPlain(e) || typeof e.cmd !== 'string' || !approved.has(e.cmd));
  if (!fresh.length) return null;
  const cmds = fresh.map((e: unknown) => cleanText(isPlain(e) ? e.cmd : undefined)).join('`, `');
  return why(`the gate on the merged head skipped main's check \`${cmds}\`, which the approved record did not skip`);
}

/** What the approval rules read of a job. The id seeds the spot-check audit. */
export interface ApprovalJob {
  id: string;
  type?: unknown;
  risk?: unknown;
  plan?: unknown;
  lastGate?: unknown;
  hostCheck?: unknown;
  [field: string]: unknown;
}

/** What the approval rules read of the config. */
export type ApprovalConfig = Pick<Config, 'approval' | 'charter' | 'growth'>;

/** The approval rules' input: the job, the approver's recommendation, the changed files (null: unreadable) and the tree's size. */
export interface ApprovalInput {
  job: ApprovalJob;
  recommendation?: unknown;
  files?: unknown;
  size?: unknown;
}

/**
 * The approver agent recommends; this decides. An agent can always escalate, but it can only
 * merge when every deterministic rule also allows it.
 */
export function decideApproval({ job, recommendation, files = [], size = null }: ApprovalInput, cfg: ApprovalConfig = DEFAULT_CONFIG): { merge: boolean; reasons: string[] } {
  const a = cfg.approval;
  const reasons = [...(recommendation !== 'merge' ? ['Approver agent escalated'] : []), ...ruleReasons(job, files, cfg, size)];
  if (!reasons.length && a.auditRate > 0 && hashFraction(job.id) < a.auditRate) {
    reasons.push(`Spot-check audit (${Math.round(a.auditRate * 100)}% of auto-mergeable jobs get a human look)`);
  }
  return { merge: reasons.length === 0, reasons };
}

/**
 * Does the approver agent need to run? Not when a rule already sends the job to a human whatever it recommends:
 * then `reasons` lists those rules, in decideApproval's order and wording. The spot-check audit is not such a
 * reason: it samples jobs the rules would merge so a human can check the approver's judgement, so an audited job
 * still runs the approver, and decideApproval escalates it afterwards.
 */
export function decideApprover({ job, files = [], size = null }: Omit<ApprovalInput, 'recommendation'>, cfg: ApprovalConfig = DEFAULT_CONFIG): { run: boolean; reasons: string[] } {
  const reasons = ruleReasons(job, files, cfg, size);
  return { run: reasons.length === 0, reasons };
}

/** The first line of a decision.md the factory wrote itself; `approve` refuses such a file as the approver's. */
export const CODE_DECISION_TITLE = '# Decision: escalate (written by the factory; the approver did not run)';

/** Is this decision.md text the factory's own (its first line is CODE_DECISION_TITLE)? Never throws. */
export function isCodeDecision(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  // split with a limit of 1 always gives one element.
  const first = text.split('\n', 1)[0] ?? '';
  return (first.endsWith('\r') ? first.slice(0, -1) : first) === CODE_DECISION_TITLE;
}

/**
 * The decision.md the factory writes when decideApprover skips the approver: the rule reasons, the pull request,
 * what nobody checked, the gate record and the round's review verdicts. Reads every field defensively and states
 * each gap in words; never throws for any value JSON.parse can return.
 */
export function renderCodeDecision(job: unknown, reasons: unknown): string {
  const j = isPlain(job) ? job : {};
  const why = (Array.isArray(reasons) ? reasons : []).filter((r: unknown): r is string => typeof r === 'string').map((r) => `- ${cleanText(r)}`);
  const round = typeof j.round === 'number' && Number.isSafeInteger(j.round) ? j.round : null;
  const shownRound = round ?? '?';
  const url = isPlain(j.pr) ? j.pr.url : undefined;
  const pr = typeof url === 'string'
    ? `- Pull request: ${cleanText(url)}`
    : `- No pull request: review the branch \`${cleanText(j.branch)}\` locally.`;
  return [
    CODE_DECISION_TITLE,
    '',
    '## Why',
    'The rules already require a human to approve this merge, so the factory did not run the approver agent.',
    ...(why.length ? why : ['- No reason was recorded.']),
    '',
    '## For the human',
    pr,
    '- Not checked by anyone: whether the diff does what the issue asked, whether it stays inside the scope in intake.md, whether pr.md is true, and whether the reviews were deep enough. The approver checks these, and it did not run.',
    '- The question: should this merge as it stands?',
    '',
    '## Checked',
    `### Gate, round ${shownRound}`,
    ...gateLines(j.lastGate),
    '',
    `### Reviews, round ${shownRound}`,
    ...verdictLines(j.verdicts, round),
    '',
  ].join('\n');
}

/** The gate record as decision.md lines: the commit, each check's result, each skipped check. */
function gateLines(gate: unknown): string[] {
  if (!isPlain(gate)) return ['- No gate record.'];
  const checks = (Array.isArray(gate.checks) ? gate.checks : []).filter(isPlain)
    .map((c) => `- ${c.pass === true ? 'PASS' : 'FAIL'} \`${cleanText(c.cmd)}\` (${cleanText(c.set)})`);
  const { skipped } = gate;
  const skips = skipped === undefined ? []
    : !Array.isArray(skipped) ? ['- The record of skipped checks cannot be read.']
      : skipped.map((e: unknown): Record<string, unknown> => (isPlain(e) ? e : {})).map((e) => `- SKIPPED \`${cleanText(e.cmd)}\`: replaced by \`${cleanText(e.replacedBy)}\``);
  return [
    `- Commit: ${typeof gate.head === 'string' ? cleanText(gate.head.slice(0, 7)) : '?'}`,
    ...(checks.length ? checks : ['- No checks ran.']),
    ...skips,
  ];
}

/** One line per reviewer's verdict in `round` (null when the round cannot be read). */
function verdictLines(verdicts: unknown, round: number | null): string[] {
  const entry = round !== null && isPlain(verdicts) && Object.hasOwn(verdicts, round) ? verdicts[round] : undefined;
  const record = isPlain(entry) ? entry : {};
  const lines = Object.entries(record).map(([name, v]) => {
    const e = isPlain(v) ? v : {};
    const summary = typeof e.summary === 'string' && e.summary ? `: ${cleanText(e.summary)}` : '';
    return `- ${cleanText(name)} (${cleanText(e.verdict)})${summary}`;
  });
  return lines.length ? lines : [`- No verdicts recorded for round ${round ?? '?'}.`];
}

/** Every deterministic reason a job needs a human, whatever the approver recommends: the shared core of decideApproval and decideApprover. */
function ruleReasons(job: ApprovalJob, files: unknown, cfg: ApprovalConfig, size: unknown = null): string[] {
  const a = cfg.approval;
  const reasons: string[] = [];
  if (!a.autoMerge) reasons.push('Auto-merge is turned off');
  if (isObject(job.plan) && job.plan.autoMerge === false) reasons.push(`A ${job.type} is never merged without a human`);
  if (a.escalateRisk.some((r) => r === job.risk)) reasons.push(`Risk is ${job.risk}`);
  // files null (or not a list) means the changed files could not be read: fail closed rather than pass every path rule.
  const list = Array.isArray(files) ? files : null;
  const touched = (list ?? []).filter((f: unknown): f is string => typeof f === 'string' && matchesAny(f, a.escalatePaths));
  if (touched.length) reasons.push(`Touches protected paths: ${touched.slice(0, 5).join(', ')}`);
  if (list === null) reasons.push('Could not list the files this job changed, so protected paths and the product charter were not checked');
  else {
    const charter = charterFiles(list, cfg);
    if (charter.length) reasons.push(`Changes the product charter: ${charter.slice(0, 5).join(', ')}`);
  }
  const gate = job.lastGate;
  if (!gate || (isObject(gate) && gate.none)) reasons.push('The gate ran no checks, so nothing verified this build');
  reasons.push(...skipReasons(gate));
  const host = job.hostCheck;
  if (isObject(host) && host.next === 'wait') reasons.push(`The host will refuse the merge: ${host.reason}`);
  // The size budget (#510): `size` is the tree at the gated head, measured only while growth.budget is on.
  const budget = sizeBudgetReason({ job, size }, cfg);
  if (budget) reasons.push(budget);
  return reasons;
}
