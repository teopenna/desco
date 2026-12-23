// Part of factory/lib/core.mts: the routing area (#576), whose public names routing/index.mts lists.
// Which reviewers a job gets, and on which model.
// Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { lookup } from '../values.mts';
import { riskIndex } from './risk.mts';
import { decideFastLane } from './fast-lane.mts';
import { customReviewers, customTriggered } from './custom-reviewers.mts';
import type { Config, Playbook } from '../config-types.mts';

/** One reviewer of a job: its name and the model it runs on. */
export interface Reviewer {
  name: string;
  model: string;
}

/** What route reads of a job's classification. */
export interface RouteInput {
  risk?: unknown;
  surfaces?: readonly unknown[];
  type?: unknown;
  pain?: unknown;
}

/**
 * Which reviewers a job gets, and on which model. Decided once, at intake (or when a pre-scoped ticket's child is
 * created), from type, risk, pain and surfaces; a fast-lane job (decideFastLane) gets only code. The custom reviewers of
 * routing.custom (customReviewers) whose trigger fires follow the built-in ones, in the config's order (#483).
 */
export function route({ risk, surfaces = [], type = 'feature', pain = 'low' }: RouteInput, cfg: Config = DEFAULT_CONFIG): Reviewer[] {
  // Read as a property lookup, as it always was: a risk or type that names no entry finds the medium model or no playbook.
  const byRisk: Readonly<Record<string, string | undefined>> = cfg.models.reviewer;
  // An own entry only: a risk named `constructor` is an unknown risk, not the Object function (#557).
  const model = lookup(byRisk, risk) || cfg.models.reviewer.medium;
  if (decideFastLane({ type, risk, pain, surfaces }, cfg).lane) return [{ name: 'code', model }];
  const r = cfg.routing;
  const playbooks: Readonly<Record<string, Playbook | undefined>> = cfg.playbooks;
  const playbook: Partial<Playbook> = (playbooks ? lookup(playbooks, type) : undefined) || {};
  const names = [...(playbook.always || r.always)];
  const among = (list: readonly string[] | undefined): boolean => {
    const listed: readonly string[] = list ?? [];
    return surfaces.some((s) => typeof s === 'string' && listed.includes(s));
  };
  const riskAtLeast = riskIndex(risk) >= riskIndex(r.security.minRisk);
  if (riskAtLeast || among(r.security.surfaces)) names.push('security');
  if (among(r.privacy.surfaces)) names.push('privacy');
  if (among(r.ui.surfaces)) names.push(...(r.ui.reviewers ?? []));
  if (riskIndex(risk) >= riskIndex(r.doubt.minRisk)) names.push('doubt');
  const a = r.architecture;
  const archTypes: readonly string[] = a.types ?? [];
  if (riskIndex(risk) >= riskIndex(a.minRisk) || pain === a.pain || (typeof type === 'string' && archTypes.includes(type))) names.push('architecture');
  if (among(r.performance.surfaces)) names.push('performance');
  for (const [name, t] of customReviewers(cfg)) if (customTriggered(t, { risk, surfaces, type })) names.push(name);
  return [...new Set(names)].map((name) => ({ name, model }));
}
