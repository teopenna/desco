// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { isOneOf } from '../values.mts';
import { parseDiff } from '../diff.mts';
import { conflictRegions } from './conflict-blocks.mts';
import type { Config } from '../config-types.mts';
import type { DiffHunk } from '../diff.mts';
import type { Region } from './conflict-blocks.mts';

// A hunk is inside when its old lines fit in one region. A pure insertion comes after line oldStart, so it is
// inside only between the marker lines: never directly before the opening marker or after the closing one.
const hunkInside = ({ oldStart, oldLines }: DiffHunk, regions: readonly Region[]): boolean => regions.some(([start, end]) => (oldLines === 0
  ? start <= oldStart && oldStart < end
  : start <= oldStart && oldStart + oldLines - 1 <= end));

/**
 * The facts about a round's resolution of a base conflict, gathered by job.mjs: `texts` holds the merged text of each
 * conflicted path that could be read, `wholeFile` the paths git reported as binary or modify/delete conflicts.
 */
export interface PanelResolution {
  conflicted?: readonly string[];
  files?: readonly string[];
  diff?: string;
  texts?: Readonly<Record<string, string>>;
  wholeFile?: readonly string[];
}

/** What decidePanel reads of a round: why it was reopened, the verdicts of the round before, and the resolution. */
export interface PanelFacts {
  reopened?: { round?: unknown; rule?: unknown } | null;
  previous?: Readonly<Record<string, { verdict?: unknown } | null | undefined>> | null;
  resolution?: PanelResolution | null;
}

/** What decidePanel reads of a job: its round and its reviewers. */
export interface PanelJob {
  round?: number;
  reviewers: readonly { name: string }[];
}

/** Who reviews a round, by which rule, why, and the changes that lay outside the conflict. */
export interface PanelDecision {
  reviewers: string[];
  rule: 'full' | 'conflict-only';
  reason: string;
  beyond: string[];
}

/** What a round's resolution changed outside the conflict blocks: `path`, or `path:<oldStart>` per hunk. */
function beyondConflict({ conflicted = [], files = [], diff = '', texts = {}, wholeFile = [] }: PanelResolution): string[] {
  const hunks = new Map(parseDiff(diff).map((f) => [f.path, f.hunks]));
  const beyond: string[] = [];
  for (const path of new Set([...files, ...hunks.keys()])) {
    if (!conflicted.includes(path)) { beyond.push(path); continue; }
    const regions = conflictRegions(texts[path]);
    if (!regions.length) { // no markers: only a binary or modify/delete conflict git reported is all conflict
      if (!wholeFile.includes(path)) beyond.push(path);
      continue;
    }
    const own = hunks.get(path) || [];
    if (!own.length) { beyond.push(path); continue; } // deleted outright, or a mode-only change
    for (const h of own) if (!hunkInside(h, regions)) beyond.push(`${path}:${h.oldStart}`);
  }
  return beyond;
}

/**
 * Who reviews this round. A round reopened only because the base moved, after every reviewer passed the round
 * before, gets cfg.routing.conflictOnly when every change since the reviewed head (merged with the base) lies
 * inside a conflict block. Anything else, including any fact that could not be read, gets the full panel.
 * `resolution` is null or { conflicted, files, diff, texts, wholeFile }, gathered by job.mjs: `texts` holds the
 * merged text of each conflicted path that could be read, `wholeFile` the paths git reported as binary or
 * modify/delete conflicts.
 */
export function decidePanel({ reopened, previous, resolution }: PanelFacts, job: PanelJob, cfg: Config = DEFAULT_CONFIG): PanelDecision {
  const all = job.reviewers.map((r) => r.name);
  const full = (reason: string, beyond: string[] = []): PanelDecision => ({ reviewers: all, rule: 'full', reason, beyond });
  if (!reopened || reopened.round !== job.round || !isOneOf(['base-conflict', 'base-checks'], reopened.rule)) return full('a normal round');
  const unpassed = all.filter((n) => !(previous && Object.hasOwn(previous, n) && previous[n]?.verdict === 'pass'));
  if (unpassed.length) return full(`not every reviewer passed the round before (${unpassed.join(', ')})`);
  if (!resolution) return full('the resolution could not be read');
  const texts = resolution.texts || {};
  const unread = (path: string): boolean => !Object.hasOwn(texts, path);
  if ((resolution.conflicted || []).some(unread)) return full('the resolution could not be read');
  const beyond = beyondConflict(resolution);
  if (beyond.length) return full('the resolution changes lines outside the conflict', beyond.slice(0, 20));
  const reviewers = all.filter((n) => (cfg.routing.conflictOnly || []).includes(n));
  if (!reviewers.length) return full('no conflict-only reviewer is on this job');
  return { reviewers, rule: 'conflict-only', reason: 'only the base conflict was resolved', beyond: [] };
}
