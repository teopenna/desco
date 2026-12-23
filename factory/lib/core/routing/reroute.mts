// Part of factory/lib/core.mts: the routing area (#576), whose public names routing/index.mts lists.
// What the diff adds to a job's routing at each gate pass, and the gate file's Re-route section.
// Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { DEFAULT_CONFIG, SURFACES } from '../config/index.mts';
import { isObject, isOneOf, isPlain } from '../values.mts';
import { decideFastLane, surfacesFromPaths } from './fast-lane.mts';
import { route } from './route.mts';
import type { Reviewer } from './route.mts';
import type { Config, Surface } from '../config-types.mts';

/** A surface decideReroute adds, with the changed paths that brought it. */
export interface AddedSurface {
  name: Surface;
  paths: string[];
}

/** A reviewer decideReroute adds, and the surfaces (or 'size') that brought it. */
export interface AddedReviewer extends Reviewer {
  because: string[];
}

/** The size reason of decideReroute: the gate's changed-line count and the threshold it reached. */
export interface SizeReason {
  lines: number;
  minLines: number;
}

/** What decideReroute added, and why. */
export interface RerouteAdded {
  surfaces: AddedSurface[];
  reviewers: AddedReviewer[];
  leftLane: boolean;
  size?: SizeReason;
  redesign?: { rule: 'surprise-surface'; surfaces: AddedSurface[] };
}

/** A job's routing after a gate pass: its surfaces and reviewers (its own first, as stored), its plan's stages when they changed, and what was added. */
export interface Reroute {
  surfaces: unknown[];
  reviewers: unknown[];
  stages: unknown[] | null;
  added: RerouteAdded;
}

/** What decideReroute reads: the job, the changed paths and the gate's changed-line count. */
export interface RerouteInput {
  job?: unknown;
  files?: unknown;
  lines?: unknown;
}

/**
 * What the diff adds to a job's routing, decided at each gate pass. Add-only: never removes, reorders or re-models a
 * surface or reviewer. A reviewer is added for one of two reasons. A surface reason: the added surfaces bring it,
 * route() of the job's own surfaces does not name it and the job does not have it, so a config change since the job
 * was planned never adds one. A size reason: `lines`, the gate's changed-line count, is at least
 * routing.simplification.minLines, the job is not in the fast lane after this pass, and it has no simplification
 * reviewer; that reviewer comes last with because ['size'], and added.size records { lines, minLines } (absent when the
 * size rule added nothing).
 * A fast-lane job whose diff has a path that is not trivial gains the logic surface for those paths and leaves the lane
 * (added.leftLane), so route() brings back the reviewers the lane dropped.
 * A diff that adds a surface listed in routing.redesign.surfaces (redesignSurfaces) also sets added.redesign, { rule: 'surprise-surface', surfaces }, and, when job.plan.stages is a list, adds the design, spec check (when cfg.specReview is on) and human plan review stages that list lacks; the gate then sends the job back to design (absent when nothing listed was added).
 */
export function decideReroute({ job, files, lines }: RerouteInput = {}, cfg: Config = DEFAULT_CONFIG): Reroute {
  const j = isObject(job) ? job : {};
  const surfaces: unknown[] = Array.isArray(j.surfaces) ? [...j.surfaces] : [];
  const reviewers: unknown[] = Array.isArray(j.reviewers) ? [...j.reviewers] : [];
  const cls = { type: j.type, risk: j.risk, pain: j.pain };
  const inLane = decideFastLane({ ...cls, surfaces }, cfg).lane;
  const found = surfacesFromPaths(files, cfg);
  const atGate = inLane && Array.isArray(files) ? decideFastLane({ ...cls, surfaces, files }, cfg) : null;
  const touched = atGate?.rule === 'path' ? [...found.filter((d) => d.surface !== 'logic'), { surface: 'logic' as const, paths: atGate.paths }] : found;
  const addedSurfaces: AddedSurface[] = touched.filter((d) => !surfaces.includes(d.surface)).map(({ surface, paths }) => ({ name: surface, paths }));
  const routeWith = (extra: readonly unknown[]): Reviewer[] => route({ ...cls, surfaces: [...surfaces, ...extra] }, cfg);
  const nameOf = (r: unknown): unknown => (isObject(r) ? r.name : undefined);
  const has = new Set([...routeWith([]), ...reviewers].map(nameOf).filter((n): n is string => typeof n === 'string'));
  const bySurface: AddedReviewer[] = !addedSurfaces.length ? [] : routeWith(addedSurfaces.map((s) => s.name)).filter((r) => !has.has(r.name)).map(({ name, model }) => {
    const because = addedSurfaces.filter((s) => routeWith([s.name]).some((r) => r.name === name)).map((s) => s.name);
    return { name, model, because: because.length ? because : addedSurfaces.map((s) => s.name) };
  });
  const after = [...surfaces, ...addedSurfaces.map((s) => s.name)];
  const leftLane = inLane && !decideFastLane({ ...cls, surfaces: after }, cfg).lane;
  const size = sizeReason(lines, cfg, (!inLane || leftLane) && !has.has('simplification'));
  const models: Readonly<Record<string, string | undefined>> = cfg.models.reviewer;
  const ownModel = typeof cls.risk === 'string' && Object.hasOwn(models, cls.risk) ? models[cls.risk] : undefined;
  const model = typeof ownModel === 'string' ? ownModel : cfg.models.reviewer.medium;
  const addedReviewers: AddedReviewer[] = size ? [...bySurface, { name: 'simplification', model, because: ['size'] }] : bySurface;
  const all: unknown[] = [...reviewers, ...addedReviewers.map((r) => ({ name: r.name, model: r.model }))];
  const listed = redesignSurfaces(cfg);
  const redesign = addedSurfaces.filter((s) => listed.has(s.name)).map(({ name, paths }) => ({ name, paths: [...paths] }));
  const plan = j.plan;
  const stored: unknown = isObject(plan) ? plan.stages : undefined;
  const storedList: readonly unknown[] | null = Array.isArray(stored) ? stored : null;
  const at = addedReviewers.length && storedList ? storedList.findIndex((s) => typeof s === 'string' && s.startsWith('review (')) : -1;
  const names = all.map(nameOf).filter((n): n is string => typeof n === 'string');
  const reviewed = at < 0 || !storedList ? null : storedList.map((s, i) => (i === at ? `review (${names.join(', ')})` : s));
  const stages = redesign.length && storedList ? returnStages(reviewed || storedList, cfg) : reviewed;
  const added: RerouteAdded = {
    surfaces: addedSurfaces, reviewers: addedReviewers, leftLane, ...(size && { size }),
    ...(redesign.length ? { redesign: { rule: 'surprise-surface', surfaces: redesign } } : {}),
  };
  return { surfaces: after, reviewers: all, stages, added };
}

/** The surfaces in routing.redesign.surfaces that are SURFACES names, compared exactly; empty for any other shape. */
function redesignSurfaces(cfg: Config): Set<Surface> {
  const section = isPlain(cfg.routing) && isPlain(cfg.routing.redesign) ? cfg.routing.redesign.surfaces : undefined;
  const listed: readonly unknown[] = Array.isArray(section) ? section : [];
  return new Set(listed.filter((s): s is Surface => isOneOf(SURFACES, s)));
}

/** A copy of a plan's stages with the ones a return to design runs before the rebuild, each added only when absent and its anchor is there. */
function returnStages(stages: readonly unknown[], cfg: Config): unknown[] {
  const out = [...stages];
  const insert = (stage: string, anchor: string, offset: number): void => {
    const i = out.indexOf(anchor);
    if (!out.includes(stage) && i >= 0) out.splice(i + offset, 0, stage);
  };
  insert('design', 'spec', 0);
  if (cfg.specReview) insert('spec check', 'spec', 1);
  insert('human plan review', 'build', 0);
  return out;
}

/** The size reason of decideReroute: { lines, minLines } when `eligible` and the count reaches routing.simplification.minLines, else null. */
function sizeReason(lines: unknown, cfg: Config, eligible: boolean): SizeReason | null {
  const section: unknown = cfg.routing.simplification;
  const minLines = isPlain(section) ? section.minLines : undefined;
  const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  return eligible && count(lines) && count(minLines) && lines >= minLines ? { lines, minLines } : null;
}

/** What renderReroute reads: decideReroute's `added`. */
export interface RerouteAddedInput {
  surfaces?: readonly { name: string; paths: readonly unknown[] }[];
  reviewers?: readonly { name: string; because: readonly string[] }[];
  leftLane?: unknown;
  size?: unknown;
  redesign?: unknown;
}

/**
 * The body of a gate file's "## Re-route" section: what decideReroute added and why (a surface, or the diff's size), whether the job left the fast lane, and whether it was sent back to design. Paths have LINE_BREAKERS replaced with a space.
 */
export function renderReroute(added: RerouteAddedInput | null | undefined): string {
  const surfaces = added?.surfaces || [];
  const size = isPlain(added?.size) ? added.size : null;
  if (!surfaces.length && !size) return 'Nothing added: the diff touches no surface this job lacks.';
  const paths = (p: readonly unknown[]): string => {
    const clean = p.map((x) => String(x).replace(LINE_BREAKERS, ' '));
    return clean.length > 5 ? `${clean.slice(0, 5).join(', ')}, and ${clean.length - 5} more` : clean.join(', ');
  };
  const logic = added?.leftLane === true ? surfaces.find((s) => s.name === 'logic') : undefined;
  const lane = logic ? [`The job leaves the fast lane: ${paths(logic.paths)} are not trivial docs.`] : [];
  const reviewers = (added?.reviewers || []).filter((r) => !size || r.name !== 'simplification');
  const from = surfaces.map((s) => s.name).join(', ');
  const why = !surfaces.length ? []
    : reviewers.length ? reviewers.map((r) => `Reviewer added: ${r.name}, because of ${r.because.join(', ')}.`)
      : [size ? `No reviewer is routed from ${from}.` : `No reviewer added: no reviewer is routed from ${from}.`];
  const bySize = size ? [`Reviewer added: simplification, because the diff has ${size.lines} changed lines (at least routing.simplification.minLines, ${size.minLines}).`] : [];
  const redesign = added?.redesign;
  const listed: readonly unknown[] = isPlain(redesign) && Array.isArray(redesign.surfaces) ? redesign.surfaces : [];
  const returned = listed.filter((s): s is { name: string; paths: unknown[] } => isPlain(s) && typeof s.name === 'string' && Array.isArray(s.paths));
  const back = returned.length ? [`Sent back to design: the plan did not cover ${returned.map((s) => `${s.name} (${paths(s.paths.filter((p) => typeof p === 'string'))})`).join(', ')}.`
    + ' The design, the spec and a human plan review come before the job builds again; the code built so far stays on the branch.'] : [];
  return [...surfaces.map((s) => `Surface added: ${s.name} (${paths(s.paths)}).`), ...lane, ...why, ...bySize, ...back].join('\n');
}
