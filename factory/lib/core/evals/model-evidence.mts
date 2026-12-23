// Part of factory/lib/core.mts: the evals area (#576), whose public names evals/index.mts lists. The model evidence report: each model slot's trials and status, and its Markdown.
// Callers import from core.mts, not from here.
import { byCodeUnit, dig, isPlain, lookup, own, ownField } from '../values.mts';
import { oneLine } from '../markdown.mts';
import { EVAL_ID } from './case-format.mts';
import { hasKeys } from './case-check.mts';
import { evalKeepsQuality, isModelSlot, MODEL_SLOTS, TRIAL_SIDES } from './trials.mts';
import { evalRow } from './results.mts';
import { listOf } from './shared.mts';
import type { ModelSlot, TrialResult } from './trials.mts';

/** The run names a `modelEvidence` record points to, de-duplicated, in code-unit order. Never throws. */
export function modelEvidenceRuns(evidence: unknown): string[] {
  try {
    if (!isPlain(evidence)) return [];
    const names = new Set<string>();
    for (const slot of Object.keys(evidence)) {
      const entries = evidence[slot];
      if (!Object.hasOwn(MODEL_SLOTS, slot) || !isPlain(entries)) continue;
      for (const agent of Object.keys(entries)) {
        for (const side of TRIAL_SIDES) {
          const name = ownField(entries[agent], side);
          if (typeof name === 'string' && EVAL_ID.test(name)) names.add(name);
        }
      }
    }
    return [...names].sort(byCodeUnit);
  } catch {
    return [];
  }
}

/** A slot's model read from `models`: a string or null. */
function slotModel(models: unknown, slot: string): string | null {
  const v = slot.startsWith('reviewer.') ? ownField(ownField(models, 'reviewer'), slot.slice('reviewer.'.length)) : ownField(models, slot);
  return typeof v === 'string' ? v : null;
}

/** Whether a model trial supports the slot's model, and why. */
interface TrialSupport {
  supports: boolean;
  why: string;
}

/** A model trial's `supports` and `why`, from its result and the slot's model `M`. */
function trialSupport(result: TrialResult, M: string | null): TrialSupport {
  if (result.outcome === 'not-comparable') return { supports: false, why: `not comparable: ${result.reasons.join('; ')}` };
  const [bm, cm] = [result.baseline.model, result.candidate.model];
  const keeps = result.outcome === 'keeps';
  if (M === bm) return { supports: true, why: `on the baseline model; ${oneLine(String(cm))} ${keeps ? 'also kept' : 'lost'} quality` };
  if (M === cm) return { supports: keeps, why: `${oneLine(String(cm))} ${keeps ? 'kept' : 'lost'} quality against ${oneLine(String(bm))}` };
  return { supports: false, why: `the slot's model ${M === null ? '-' : oneLine(M)} is neither run's model` };
}

/** One model trial recorded for a slot, with its result. */
export type ModelTrial = { agent: string; baseline: string; candidate: string; result: TrialResult } & TrialSupport;

/** How well a slot's model is backed by model trials. */
export type ModelSlotStatus = 'backed' | 'partly-backed' | 'untried' | 'no-eval' | 'unsupported';

/** One slot of the model evidence report. */
export interface ModelSlotReport {
  slot: ModelSlot;
  model: string | null;
  agents: string[];
  measured: string[];
  status: ModelSlotStatus;
  trials: ModelTrial[];
}

/** What modelEvidenceReport gives. */
export interface ModelEvidenceReport {
  ok: boolean;
  problems: string[];
  slots: ModelSlotReport[];
  unslotted: string[];
}

/** Every model slot with its model, the agents it drives, the model trials recorded for it in `modelEvidence` and its
 * status (backed, partly-backed, untried, no-eval or unsupported), plus the record's problems. Input:
 * `{ models, evidence, runs, agents, caseAgents }`. Never throws. */
export function modelEvidenceReport(input: unknown): ModelEvidenceReport {
  try {
    if (!isPlain(input)) return { ok: false, problems: ['the report input is not an object'], slots: [], unslotted: [] };
    const plainField = (key: string): Record<string, unknown> => { const v = ownField(input, key); return isPlain(v) ? v : {}; };
    const strings = (key: string): string[] => listOf(ownField(input, key)).filter((s): s is string => typeof s === 'string');
    const models = plainField('models');
    const runs = plainField('runs');
    const agents = [...new Set(strings('agents'))].sort(byCodeUnit);
    const caseAgents = strings('caseAgents');
    const drives = (slot: ModelSlot): string[] => { const d = MODEL_SLOTS[slot]; return d === 'reviewers' ? agents.filter((a) => a.startsWith('factory-reviewer-')) : [...d]; };
    const problems: string[] = [];
    const raw = ownField(input, 'evidence');
    if (raw !== undefined && !isPlain(raw)) problems.push('modelEvidence must be an object');
    const evidence = isPlain(raw) ? raw : {};
    const entriesOf: Record<string, { agent: string; baseline: string; candidate: string }[]> = {};
    for (const slot of Object.keys(evidence).sort(byCodeUnit)) {
      const at = `modelEvidence.${oneLine(slot)}`;
      if (!isModelSlot(slot)) { problems.push(`${at} is not a model slot`); continue; }
      const entries = evidence[slot];
      if (!isPlain(entries)) { problems.push(`${at} must be an object`); continue; }
      for (const agent of Object.keys(entries).sort(byCodeUnit)) {
        const where = `${at}.${oneLine(agent)}`;
        const e = entries[agent];
        const bad = TRIAL_SIDES.find((side) => { const v = ownField(e, side); return !(typeof v === 'string' && EVAL_ID.test(v)); });
        const [baseline, candidate] = [ownField(e, 'baseline'), ownField(e, 'candidate')];
        const problem = !drives(slot).includes(agent) ? `${where}: ${oneLine(slot)} does not drive this agent`
          : !hasKeys(e, TRIAL_SIDES) ? `${where} must hold exactly baseline and candidate`
            : bad ? `${where}.${bad} must be a run name`
              : baseline === candidate ? `${where}: baseline and candidate must be different runs` : null;
        if (problem) problems.push(problem);
        // With no problem both sides are run names; the typeof tests only tell the type checker so.
        else if (typeof baseline === 'string' && typeof candidate === 'string') own(entriesOf, slot, () => []).push({ agent, baseline, candidate });
      }
    }
    const run = (name: string): unknown => (Object.hasOwn(runs, name) ? runs[name] : null);
    const slots = Object.keys(MODEL_SLOTS).filter(isModelSlot).map((slot): ModelSlotReport => {
      const model = slotModel(models, slot);
      const driven = drives(slot);
      const measured = driven.filter((a) => caseAgents.includes(a));
      const trials = (lookup(entriesOf, slot) ?? []).map(({ agent, baseline, candidate }): ModelTrial => {
        const result = evalKeepsQuality(run(baseline), run(candidate), agent);
        return { agent, baseline, candidate, result, ...trialSupport(result, model) };
      });
      const supported = new Set(trials.filter((t) => t.supports).map((t) => t.agent));
      const unbacked = driven.some((a) => !supported.has(a));
      // A supporting trial is never not-comparable, so its candidate side is there.
      const onCandidate = trials.some((t) => t.supports && t.result.candidate?.model === model);
      const status = trials.some((t) => !t.supports) || (onCandidate && unbacked) ? 'unsupported'
        : driven.length && !unbacked ? 'backed'
          : supported.size ? 'partly-backed'
            : measured.length ? 'untried' : 'no-eval';
      return { slot, model, agents: driven, measured, status, trials };
    });
    const onSlot = new Set(slots.flatMap((s) => s.agents));
    const unslotted = agents.filter((a) => !onSlot.has(a) && !a.startsWith('factory-reviewer-'));
    return { ok: !problems.length && !slots.some((s) => s.status === 'unsupported'), problems, slots, unslotted };
  } catch {
    return { ok: false, problems: ['the model evidence could not be read'], slots: [], unslotted: [] };
  }
}

/** A trial of a report as trialText reads it: an object with a result object that, unless not comparable, holds both
 * sides' numbers and a list of cases. */
type ReportTrial = Record<string, unknown> & { result: Record<string, unknown> };
const isReportTrial = (t: unknown): t is ReportTrial => isPlain(t) && isPlain(t.result)
  && (t.result.outcome === 'not-comparable' || (isPlain(dig(t.result, 'baseline', 'numbers')) && isPlain(dig(t.result, 'candidate', 'numbers')) && Array.isArray(t.result.cases)));

/** One model trial of the report as the text of an Evidence cell. */
function trialText(t: ReportTrial): string {
  const r = t.result;
  const [agent, baseline, candidate, why] = [t.agent, t.baseline, t.candidate, t.why].map(String);
  if (r.outcome === 'not-comparable') return `${agent}: ${baseline} to ${candidate}, ${why}`;
  const num = (side: string, key: string): string => String(dig(r, side, 'numbers', key));
  const [b, c] = [(key: string): string => num('baseline', key), (key: string): string => num('candidate', key)];
  return `${agent}: ${baseline} (${String(dig(r, 'baseline', 'model'))}) to ${candidate} (${String(dig(r, 'candidate', 'model'))}), ${r.outcome === 'keeps' ? 'keeps' : 'loses'} quality: `
    + `caught ${b('caught')} to ${c('caught')} of ${b('expected')}, false alarms ${b('falseAlarms')} to ${c('falseAlarms')}, verdicts right ${b('verdictsRight')} to ${c('verdictsRight')} of ${b('verdicts')}, `
    + `unreadable ${b('unreadable')} to ${c('unreadable')}; ${listOf(r.cases).length} cases (${String(r.planted)} planted, ${String(r.clean)} clean), ${String(r.attemptsPerCase)} attempts each; ${why}`;
}

/** modelEvidenceReport's result as the Markdown `node evals/eval.mts models` prints; '' for anything else. Never throws. */
export function renderModelEvidence(report: unknown): string {
  try {
    if (!isPlain(report)) return '';
    const { slots, problems, unslotted } = report;
    if (!Array.isArray(slots) || !Array.isArray(problems) || !Array.isArray(unslotted)) return '';
    const evidence = (s: Record<string, unknown>): string => {
      const trials = listOf(s.trials);
      // A trial trialText cannot read makes the whole report unreadable: the catch below returns ''.
      if (!trials.every(isReportTrial)) throw new Error('unreadable trial');
      const agents = listOf(s.agents);
      const measured = listOf(s.measured);
      if (!trials.length) return measured.length ? `no trial; eval cases for ${measured.join(', ')}` : 'no eval';
      const supported = new Set(trials.filter((t) => t.supports === true).map((t) => t.agent));
      const missing = agents.filter((a) => !supported.has(a)).length;
      return [...trials.map(trialText), ...(supported.size && missing ? [`no supporting trial for ${missing} of ${agents.length} agents`] : [])].join(' / ');
    };
    const rows = slots.filter(isPlain).map((s) => evalRow([s.slot, typeof s.model === 'string' ? s.model : '-', s.status, evidence(s)]));
    const problemLines = problems.length ? ['Problems in modelEvidence:', ...problems.map((p: unknown) => `- ${oneLine(String(p))}`), ''] : [];
    const unslottedText = unslotted.length ? unslotted.map((a: unknown) => oneLine(String(a))).join(', ') : 'none';
    return `${['## Model evidence', '', '| Stage | Model | Status | Evidence |', '|---|---|---|---|', ...rows, '', ...problemLines, `Agents on no slot: ${unslottedText}.`].join('\n')}\n`;
  } catch {
    return '';
  }
}
