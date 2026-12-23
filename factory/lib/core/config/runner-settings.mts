// Part of factory/lib/core.mts, split by area: the config area (the headless orchestrator's settings, and the CLI and model of each stage), whose index.mts lists its public names. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import type { AdapterName, PermissionMode, RunnerConfig, StageChoice } from '../config-types.mts';
import { dig, isOneOf, isPlain } from '../values.mts';
import { DEFAULT_CONFIG } from './defaults.mts';
import { mergeConfig } from './merge.mts';

/** The CLI adapters the headless orchestrator can start agents with (runner.adapter; factory/lib/adapters.mts). */
export const ADAPTER_NAMES: readonly AdapterName[] = ['claude-code', 'codex', 'copilot', 'gemini', 'grok', 'kiro'];
const PERMISSION_MODES: readonly PermissionMode[] = ['auto', 'acceptEdits', 'dontAsk'];
const TIMEOUT_STAGES: readonly string[] = ['intake', 'decompose', 'design', 'spec', 'grill', 'acceptance', 'build', 'review', 'approve'];
const CONTROL = new RegExp(LINE_BREAKERS.source);

/**
 * The headless orchestrator's settings: `{ runner, problems }`. Each invalid entry falls back to its own default and
 * gives one problem naming the key and the value as JSON on one line; keys other than the five are ignored. Never
 * throws for a JSON value.
 */
/** The runner settings that are one value each, picked the same way. */
type RunnerScalar = 'adapter' | 'command' | 'permissionMode' | 'maxBudgetUsd' | 'reviewerFamily';

export function runnerChoice(cfg: unknown): { runner: RunnerConfig; problems: string[] } {
  const problems: string[] = [];
  const shown = (v: unknown): string => JSON.stringify(v).replace(LINE_BREAKERS, ' ');
  const defaults = DEFAULT_CONFIG.runner;
  const given = isPlain(cfg) && cfg.runner !== undefined ? cfg.runner : {};
  if (!isPlain(given)) {
    problems.push(`runner must be an object (it is ${shown(given)}).`);
    return { runner: structuredClone(defaults), problems };
  }
  const pick = <K extends RunnerScalar>(key: K, valid: (v: unknown) => v is RunnerConfig[K], message: string | ((v: unknown) => string)): RunnerConfig[K] => {
    const v = given[key];
    if (v === undefined) return defaults[key];
    if (valid(v)) return v;
    problems.push(typeof message === 'function' ? message(v) : `runner.${key} ${message} (it is ${shown(v)}).`);
    return defaults[key];
  };
  const adapter = pick('adapter', (v): v is AdapterName => isOneOf(ADAPTER_NAMES, v), `must be one of: ${ADAPTER_NAMES.join(', ')}`);
  const command = pick('command', (v): v is string | null => v === null || (typeof v === 'string' && v !== '' && !CONTROL.test(v)), 'must be null or a non-empty string without control characters');
  const permissionMode = pick('permissionMode', (v): v is PermissionMode => isOneOf(PERMISSION_MODES, v), (v) => (v === 'bypassPermissions'
    ? 'runner.permissionMode cannot be bypassPermissions: an unattended agent must not skip every permission check. Use auto, acceptEdits or dontAsk.'
    : `runner.permissionMode must be one of: ${PERMISSION_MODES.join(', ')} (it is ${shown(v)}).`));
  const timeoutMinutes = { ...defaults.timeoutMinutes };
  const minutes = given.timeoutMinutes;
  if (minutes !== undefined && !isPlain(minutes)) problems.push(`runner.timeoutMinutes must be an object of minutes by stage (it is ${shown(minutes)}).`);
  for (const [key, v] of isPlain(minutes) ? Object.entries(minutes) : []) {
    if (key !== 'default' && !TIMEOUT_STAGES.includes(key)) problems.push(`runner.timeoutMinutes has an unknown key ${JSON.stringify(key).replace(LINE_BREAKERS, ' ')}; use default or a stage: ${TIMEOUT_STAGES.join(', ')}.`);
    else if (typeof v === 'number' && v > 0 && v <= 1440) timeoutMinutes[key] = v;
    else problems.push(`runner.timeoutMinutes.${key} must be a number of minutes above 0 and at most 1440 (it is ${shown(v)}).`);
  }
  const maxBudgetUsd = pick('maxBudgetUsd', (v): v is number | null => v === null || (typeof v === 'number' && Number.isFinite(v) && v > 0), 'must be null or a number above 0');
  const stages = stageChoices(given.stages, problems);
  const reviewerFamily = pick('reviewerFamily', (v): v is 'any' | 'different' => isOneOf(REVIEWER_FAMILY, v), `must be one of: ${REVIEWER_FAMILY.join(', ')}`);
  const runner: RunnerConfig = { adapter, command, permissionMode, timeoutMinutes, maxBudgetUsd, stages, reviewerFamily };
  const models = isPlain(cfg) && isPlain(cfg.models) ? mergeConfig(DEFAULT_CONFIG.models, cfg.models) : DEFAULT_CONFIG.models;
  problems.push(...reviewerFamilyProblems(runner, models));
  return { runner, problems };
}

// ------------------------------------------------ the CLI and model of each stage (#126)

const REVIEWER_FAMILY: readonly ('any' | 'different')[] = ['any', 'different'];
const STAGE_KEYS: readonly string[] = ['adapter', 'command', 'model'];
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;

/**
 * `runner.stages`, checked: a stage of TIMEOUT_STAGES maps to `{ adapter?, command?, model? }`, run by that CLI with
 * that model in a headless run instead of `runner.adapter` and `models`. Each invalid entry is dropped with one problem.
 */
function stageChoices(given: unknown, problems: string[]): Record<string, StageChoice> {
  if (given === undefined) return {};
  const shown = (v: unknown): string => JSON.stringify(v).replace(LINE_BREAKERS, ' ');
  if (!isPlain(given)) {
    problems.push(`runner.stages must be an object of stages (it is ${shown(given)}).`);
    return {};
  }
  const out: Record<string, StageChoice> = {};
  for (const [stage, v] of Object.entries(given)) {
    const at = `runner.stages.${shown(stage).slice(1, -1)}`;
    if (!TIMEOUT_STAGES.includes(stage)) { problems.push(`${at} is not a stage; use one of: ${TIMEOUT_STAGES.join(', ')}.`); continue; }
    if (!isPlain(v)) { problems.push(`${at} must be an object with adapter, command or model (it is ${shown(v)}).`); continue; }
    const bad = Object.keys(v).find((k) => !STAGE_KEYS.includes(k));
    if (bad !== undefined) { problems.push(`${at} has an unknown key ${shown(bad)}; use adapter, command or model.`); continue; }
    if (v.adapter !== undefined && !isOneOf(ADAPTER_NAMES, v.adapter)) { problems.push(`${at}.adapter must be one of: ${ADAPTER_NAMES.join(', ')} (it is ${shown(v.adapter)}).`); continue; }
    if (v.command !== undefined && !(typeof v.command === 'string' && v.command !== '' && !CONTROL.test(v.command))) { problems.push(`${at}.command must be a non-empty string without control characters (it is ${shown(v.command)}).`); continue; }
    if (v.model !== undefined && !(typeof v.model === 'string' && MODEL_NAME.test(v.model))) { problems.push(`${at}.model must be a model name (it is ${shown(v.model)}).`); continue; }
    // The entry's own keys, in the order it wrote them.
    const choice: StageChoice = {};
    for (const key of Object.keys(v)) {
      if (key === 'adapter' && isOneOf(ADAPTER_NAMES, v.adapter)) choice.adapter = v.adapter;
      else if (key === 'command' && typeof v.command === 'string') choice.command = v.command;
      else if (key === 'model' && typeof v.model === 'string') choice.model = v.model;
    }
    out[stage] = choice;
  }
  return out;
}

/** The parts of a runner block stageRun reads, for a block that has not been checked. */
interface RunnerParts {
  adapter?: unknown;
  command?: unknown;
  stages?: unknown;
}

/**
 * Which CLI and model run one usage stage in a headless run: `{ adapter, command, model }`. A `runner.stages` entry
 * wins; without one the stage runs on `runner.adapter` with `model`, the model its `models` slot names. A stage on
 * another CLI with no command of its own runs that CLI's default command.
 */
export function stageRun(runner: RunnerConfig, model: string, usageStage: string): { adapter: AdapterName; command: string | null; model: string };
export function stageRun(runner: RunnerParts, model: unknown, usageStage: string): { adapter: unknown; command: unknown; model: unknown };
export function stageRun(runner: RunnerParts, model: unknown, usageStage: string): { adapter: unknown; command: unknown; model: unknown } {
  const stages = runner.stages;
  const s = isPlain(stages) && Object.hasOwn(stages, usageStage) ? stages[usageStage] : {};
  const adapter = dig(s, 'adapter') ?? runner.adapter;
  const command = dig(s, 'command') ?? (adapter === runner.adapter ? runner.command : null);
  return { adapter, command, model: dig(s, 'model') ?? model };
}

/**
 * The family a model name belongs to, read from the name: `claude` (Claude Code's aliases too), `openai`, `gemini`,
 * `grok`, or null when the name says nothing. Used only for the reviewer family rule.
 */
export function modelFamily(model: unknown): 'claude' | 'openai' | 'gemini' | 'grok' | null {
  if (typeof model !== 'string') return null;
  const m = model.toLowerCase();
  if (/^(?:opus|sonnet|haiku|fable)(?:$|[-.\d])|claude/.test(m)) return 'claude';
  if (/^(?:gpt|o\d|codex)|openai/.test(m)) return 'openai';
  if (m.includes('gemini')) return 'gemini';
  if (m.includes('grok')) return 'grok';
  return null;
}

/**
 * With `runner.reviewerFamily` set to `different`, one problem for each reviewer model in the builder's model family,
 * or whose family its name does not tell: reviewers then judge the build with eyes trained differently from the
 * builder's. `any`, the default, checks nothing, since a project with one CLI has one family.
 */
export function reviewerFamilyProblems(runner: unknown, models: unknown): string[] {
  if (!isPlain(runner) || runner.reviewerFamily !== 'different' || !isPlain(models)) return [];
  const builder = stageRun(runner, models.builder, 'build').model;
  const reviewers = [...new Set(Object.values(isPlain(models.reviewer) ? models.reviewer : {}).map((m) => stageRun(runner, m, 'review').model))];
  const problems: string[] = [];
  const family = modelFamily(builder);
  if (family === null) return [`runner.reviewerFamily is different, but the builder's model ${JSON.stringify(builder)} names no family the factory knows.`];
  for (const r of reviewers) {
    const f = modelFamily(r);
    if (f === null) problems.push(`runner.reviewerFamily is different, but the reviewer model ${JSON.stringify(r)} names no family the factory knows.`);
    else if (f === family) problems.push(`runner.reviewerFamily is different, but the reviewer model ${JSON.stringify(r)} is in the builder's family (${family}, ${JSON.stringify(builder)}); give review another CLI and model in runner.stages.review.`);
  }
  return problems;
}
