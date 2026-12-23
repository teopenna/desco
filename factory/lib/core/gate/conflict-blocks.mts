// Part of factory/lib/core.mts, split by area: the gate area, whose index.mts lists its public names. Callers import from core.mts, not from here.

/** A conflict block's lines: 1-based, inclusive, marker lines included. */
export type Region = [start: number, end: number];

/** Line ranges (1-based, inclusive, marker lines included) of the conflict blocks git wrote into a file. */
export function conflictRegions(text: unknown): Region[] {
  if (typeof text !== 'string' || !text) return [];
  const lines = text.split(/\r?\n/);
  const last = lines.at(-1) === '' ? lines.length - 1 : lines.length;
  const regions: Region[] = [];
  let start = 0;
  lines.forEach((line, i) => {
    if (!start && /^<{7}(?: |$)/.test(line)) start = i + 1;
    else if (start && /^>{7}(?: |$)/.test(line)) { regions.push([start, i + 1]); start = 0; }
  });
  if (start) regions.push([start, last]);
  return regions;
}

const MARKERS = { ours: /^<{7}(?: |$)/, base: /^\|{7}(?: |$)/, middle: /^={7}$/, theirs: /^>{7}(?: |$)/ };
const isMarker = (line: string): boolean => Object.values(MARKERS).some((re) => re.test(line));

/** One diff3 conflict block: its lines (as conflictRegions gives them) and the lines of each of its three sections. */
export interface Diff3Block {
  start: number;
  end: number;
  ours: string[];
  base: string[];
  theirs: string[];
}

/**
 * A conflicted file's diff3 blocks, read on its LF form ({ crlf, lines, blocks }, each block's sections as line
 * arrays), or { reason } when its line endings are mixed, it has no block, or a block or stray marker is not diff3.
 */
export function diff3Blocks(text: string): { reason: string } | { crlf: boolean; lines: string[]; blocks: Diff3Block[] } {
  const crlf = text.includes('\r');
  if (crlf && text.replace(/\r\n/g, '').match(/[\r\n]/)) return { reason: 'the file mixes line endings' };
  const lines = (crlf ? text.replace(/\r\n/g, '\n') : text).split('\n');
  const regions = conflictRegions(lines.join('\n'));
  if (!regions.length) return { reason: 'the file has no conflict markers' };

  const notDiff3 = { reason: 'a conflict block is not in diff3 form' };
  const inBlock = new Set(regions.flatMap(([s, e]) => Array.from({ length: e - s + 1 }, (_, i) => s - 1 + i)));
  const blocks: Diff3Block[] = [];
  for (const [start, end] of regions) {
    const inner = lines.slice(start, end - 1);
    const at = (re: RegExp): number[] => inner.flatMap((l, i) => (re.test(l) ? [i] : []));
    const [base, middle] = [at(MARKERS.base), at(MARKERS.middle)];
    const [b] = base;
    const [m] = middle;
    const sound = MARKERS.theirs.test(lines[end - 1] ?? '') && base.length === 1 && middle.length === 1 && b !== undefined && m !== undefined && b < m
      && !at(MARKERS.ours).length && !at(MARKERS.theirs).length;
    if (!sound) return notDiff3;
    blocks.push({ start, end, ours: inner.slice(0, b), base: inner.slice(b + 1, m), theirs: inner.slice(m + 1) });
  }
  if (lines.some((l, i) => !inBlock.has(i) && isMarker(l))) return notDiff3;
  return { crlf, lines, blocks };
}
