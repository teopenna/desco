// Part of factory/lib/core.mts: the routing area (#576), whose public names routing/index.mts lists.
// Custom reviewers (routing.custom): their names, agent, rules file and triggers.
// Callers import from core.mts, not from here.
import { RISKS, SURFACES, TYPES } from '../config/index.mts';
import { isOneOf, isPlain } from '../values.mts';
import { riskIndex } from './risk.mts';
import type { JobType, Risk, Surface } from '../config-types.mts';

// ---------------------------------------------------------------- custom reviewers (#483)

/** The reviewers the factory ships, each with its own agent, factory-reviewer-<name>. */
export const BUILTIN_REVIEWERS: readonly string[] = Object.freeze(['code', 'qa', 'security', 'privacy', 'ux', 'ui', 'doubt', 'architecture', 'performance', 'simplification']);
// The one agent every custom reviewer runs as; it reads the reviewer's rules from customReviewerPath(name).
export const CUSTOM_REVIEWER_AGENT = 'factory-reviewer-custom';
const CUSTOM_NAME_MAX = 40;
const CUSTOM_KEYS = ['always', 'minRisk', 'surfaces', 'types'];

/** A custom reviewer's trigger, as customReviewerProblems accepts it. */
export interface CustomTrigger {
  always?: boolean;
  minRisk?: Risk;
  surfaces?: Surface[];
  types?: JobType[];
}

/** The agent a reviewer runs as: its own for a built-in reviewer, CUSTOM_REVIEWER_AGENT for any other name. */
export const reviewerAgent = (name: unknown): string => (isOneOf(BUILTIN_REVIEWERS, name) ? `factory-reviewer-${name}` : CUSTOM_REVIEWER_AGENT);

/** Where a custom reviewer's rules live, relative to the repository root. The installer never writes factory/custom/. */
export const customReviewerPath = (name: unknown): string => `factory/custom/reviewers/${name}.md`;

/** Is a name one a custom reviewer may have: lower-case words joined by single hyphens, at most CUSTOM_NAME_MAX characters, and no built-in reviewer's name? */
export function customReviewerName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= CUSTOM_NAME_MAX && /^[a-z]/.test(name) && name.split('-').every((part) => /^[a-z0-9]+$/.test(part)) && !BUILTIN_REVIEWERS.includes(name) && name !== 'custom';
}

/** What is wrong with one custom reviewer's trigger, as sentences; [] when it is well formed. */
function customTriggerProblems(name: string, t: unknown): string[] {
  const at = `routing.custom.${name}`;
  if (!isPlain(t)) return [`${at} must be an object with always, minRisk, surfaces or types.`];
  const problems = Object.keys(t).filter((k) => !CUSTOM_KEYS.includes(k)).map((k) => `${at}.${k} is not a trigger: use always, minRisk, surfaces or types.`);
  if (t.always !== undefined && typeof t.always !== 'boolean') problems.push(`${at}.always must be true or false.`);
  if (t.minRisk !== undefined && !isOneOf(RISKS, t.minRisk)) problems.push(`${at}.minRisk must be one of: ${RISKS.join(', ')}.`);
  for (const [key, known] of [['surfaces', SURFACES], ['types', TYPES]] as const) {
    const list = t[key];
    if (list === undefined) continue;
    if (!Array.isArray(list) || !list.every((v) => isOneOf(known, v))) problems.push(`${at}.${key} must be a list of: ${known.join(', ')}.`);
  }
  const some = (list: unknown): boolean => Array.isArray(list) && list.length > 0;
  if (!problems.length && t.always !== true && t.minRisk === undefined && !some(t.surfaces) && !some(t.types)) problems.push(`${at} has no trigger, so it would never run: set always, minRisk, surfaces or types.`);
  return problems;
}

/** Is `t` a trigger customReviewerProblems accepts for `name`? */
const goodTrigger = (name: string, t: unknown): t is CustomTrigger => !customTriggerProblems(name, t).length;

/**
 * What is wrong with routing.custom (#483), as sentences; [] when it is absent or well formed. Each key is a custom
 * reviewer's name (customReviewerName) and each value its trigger: always (true), minRisk (a risk), surfaces and types
 * (lists). Pure; never throws.
 */
export function customReviewerProblems(cfg: unknown): string[] {
  try {
    const custom = isPlain(cfg) && isPlain(cfg.routing) ? cfg.routing.custom : undefined;
    if (custom === undefined) return [];
    if (!isPlain(custom)) return ['routing.custom must be an object from reviewer name to trigger.'];
    return Object.entries(custom).flatMap(([name, t]) => (customReviewerName(name)
      ? customTriggerProblems(name, t)
      : [`routing.custom: "${name}" is not a custom reviewer name: use lower-case words joined by hyphens, at most ${CUSTOM_NAME_MAX} characters, and none of ${[...BUILTIN_REVIEWERS, 'custom'].join(', ')}.`]));
  } catch {
    return ['routing.custom could not be read.'];
  }
}

/** The custom reviewers routing.custom names, in its order, each with its trigger; those customReviewerProblems faults are left out. */
export function customReviewers(cfg: unknown): [string, CustomTrigger][] {
  const custom = isPlain(cfg) && isPlain(cfg.routing) && isPlain(cfg.routing.custom) ? cfg.routing.custom : {};
  return Object.entries(custom).flatMap(([name, t]): [string, CustomTrigger][] => (customReviewerName(name) && goodTrigger(name, t) ? [[name, t]] : []));
}

/** Does a custom reviewer's trigger fire for a job: always, a risk at least minRisk, one of its surfaces, or its type? */
export function customTriggered(t: CustomTrigger, { risk, surfaces, type }: { risk: unknown; surfaces: readonly unknown[]; type: unknown }): boolean {
  return t.always === true
    || (t.minRisk !== undefined && riskIndex(risk) >= riskIndex(t.minRisk))
    || (t.surfaces ?? []).some((s) => surfaces.includes(s))
    || (t.types ?? []).some((x) => x === type);
}
