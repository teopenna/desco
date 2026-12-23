// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { EXPECTED, parseBoundaryProbes, probe, probeTable, ruleAnchors } from '../spec/index.mts';
import type { Probe } from '../spec/index.mts';
import { fenced, sectionLines } from '../markdown.mts';
import { NEW_PROBE, commentedLines, probeKey } from '../tables.mts';

/** What missingProbesBeyond reads: the spec, the grill or build file's text and name, and the diff. */
export interface ProbesBeyondInput {
  spec?: unknown;
  text?: unknown;
  file?: unknown;
  diff?: unknown;
}

/** Does grill-N.md or build-N.md (`text`, named `file`) add a probe row the spec's table does not have? */
export function missingProbesBeyond({ spec, text, file, diff = '' }: ProbesBeyondInput = {}, cfg: unknown = DEFAULT_CONFIG): Probe[] {
  const anchors = ruleAnchors({ spec, diff }, cfg);
  const own = parseBoundaryProbes(spec);
  if (!anchors.spec.length && !anchors.diff.length && !own) return [];
  // Invisible characters go too, so a zero-width space neither fills an Input nor makes a copied row new.
  const known = new Set((own?.rows || []).map((r) => probeKey(r.input)));
  const { rows } = probeTable(sectionLines(commentedLines(fenced(text, true)), 'Probes beyond the spec') || []);
  if (rows.some((r) => EXPECTED.test(r.expected) && NEW_PROBE.test(probeKey(r.input)) && !known.has(probeKey(r.input)))) return [];
  return [probe('probes-beyond-missing', `${file} needs a "## Probes beyond the spec" section: a | Probe | Input | Expected | table with at least one hostile row whose Input is not in the spec's Boundary probes table and whose Expected is pass or hold (lesson L10).`)];
}
