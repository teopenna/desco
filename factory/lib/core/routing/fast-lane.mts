// Part of factory/lib/core.mts: the routing area (#576), whose public names routing/index.mts lists.
// The fast lane, and the surfaces the changed paths touch.
// Callers import from core.mts, not from here.
import { DEFAULT_CONFIG, SURFACES } from '../config/index.mts';
import { charterGlobs, matchesAny } from '../paths.mts';
import { isObject, isPlain } from '../values.mts';
import type { Surface } from '../config-types.mts';

/** Why a job is in the fast lane or out of it, as decideFastLane names it. */
export type FastLaneRule = 'off' | 'invalid' | 'type' | 'risk' | 'pain' | 'surface' | 'path' | 'fast-lane';

/** Whether a job is in the fast lane, by which rule, and the changed paths that are not trivial when that keeps it out. */
export type FastLane =
  | { lane: true; rule: 'fast-lane' }
  | { lane: false; rule: 'path'; paths: string[] }
  | { lane: false; rule: Exclude<FastLaneRule, 'fast-lane' | 'path'> };

/**
 * Is this job in the fast lane: no design stage unless a design trigger adds one (planJob), one reviewer (code), and no
 * spec check unless planJob's front-page rule adds one? A bug that recurred (decideRecurrence) also gets the design stage.
 * Decided from type, risk, pain and surfaces, and at the gate also from the changed paths (`files`): each must be
 * trivial, that is under fastLane.paths, outside fastLane.exclude, approval.escalatePaths and the charter, and of no
 * surface but docs. Never throws; anything it cannot read keeps the job out of the lane.
 */
export function decideFastLane(input: unknown, cfg: unknown = DEFAULT_CONFIG): FastLane {
  try {
    if (!isPlain(cfg)) return { lane: false, rule: 'off' };
    const lane = cfg.fastLane;
    const escalate = isPlain(cfg.approval) ? cfg.approval.escalatePaths : undefined;
    if (!isPlain(lane)) return { lane: false, rule: 'off' };
    const { types, paths: prose, exclude } = lane;
    if (!Array.isArray(types) || !Array.isArray(prose) || !Array.isArray(exclude) || !Array.isArray(escalate) || !types.length) return { lane: false, rule: 'off' };
    if (!isPlain(input)) return { lane: false, rule: 'invalid' };
    const { type = 'feature', risk, pain = 'low', surfaces = [], files } = input;
    const badSurfaces = !Array.isArray(surfaces) || surfaces.some((x) => typeof x !== 'string');
    if (badSurfaces || (files !== undefined && !Array.isArray(files))) return { lane: false, rule: 'invalid' };
    const strings = (list: readonly unknown[]): string[] => list.filter((g): g is string => typeof g === 'string');
    if (!strings(types).some((t) => t === type)) return { lane: false, rule: 'type' };
    if (risk !== 'low') return { lane: false, rule: 'risk' };
    if (pain !== 'low') return { lane: false, rule: 'pain' };
    const named: readonly unknown[] = surfaces;
    if (named.some((x) => x !== 'docs')) return { lane: false, rule: 'surface' };
    if (files === undefined) return { lane: true, rule: 'fast-lane' };
    const trivialPaths = strings(prose);
    const excluded = [...strings(exclude), ...strings(escalate), ...charterGlobs(cfg)];
    const trivial = (p: string): boolean => matchesAny(p, trivialPaths, { ignoreCase: true }) && !matchesAny(p, excluded, { ignoreCase: true })
      && surfacesFromPaths([p], cfg).every((d) => d.surface === 'docs');
    const seen = new Set<string>();
    const paths: string[] = [];
    const changed: readonly unknown[] = files;
    for (const p of changed) {
      if (typeof p !== 'string' || !p || seen.has(p)) continue;
      seen.add(p);
      if (!trivial(p)) paths.push(p);
    }
    return paths.length ? { lane: false, rule: 'path', paths } : { lane: true, rule: 'fast-lane' };
  } catch {
    return { lane: false, rule: 'invalid' };
  }
}

/** A surface the changed paths touch, with the paths that matched it. */
export interface SurfaceHit {
  surface: Surface;
  paths: string[];
}

/** The surfaces the changed paths touch (cfg.surfacePaths, case ignored), in SURFACES order, each with the paths that matched it. */
export function surfacesFromPaths(files: unknown, cfg: unknown = DEFAULT_CONFIG): SurfaceHit[] {
  const sp = isObject(cfg) ? cfg.surfacePaths : undefined;
  if (!Array.isArray(files) || !isPlain(sp)) return [];
  const given: readonly unknown[] = files;
  const paths = [...new Set(given.filter((f): f is string => typeof f === 'string' && f !== ''))];
  return SURFACES.flatMap((surface) => {
    const listed = Object.hasOwn(sp, surface) ? sp[surface] : undefined;
    const globs = Array.isArray(listed) ? listed.filter((g): g is string => typeof g === 'string') : [];
    const hit = paths.filter((p) => matchesAny(p, globs, { ignoreCase: true }));
    return hit.length ? [{ surface, paths: hit }] : [];
  });
}
