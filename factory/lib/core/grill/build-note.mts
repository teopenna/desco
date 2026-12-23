// Part of factory/lib/core.mts: the grill area (#578), whose public names grill/index.mts lists.
// The build check: whether the builder's note accounts for every acceptance criterion, and the gate's evidence section.
// Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { DEFAULT_CONFIG } from '../config/index.mts';
import { parseBoundaryProbes, ruleAnchors } from '../spec/index.mts';
import { missingProbesBeyond } from '../context/index.mts';
import { fenced, itemEvidence, noteItems, sectionLines, specCriteria } from '../markdown.mts';
import type { Probe, RuleAnchors } from '../spec/index.mts';

const CITE_HOW = 'Cite a committed file in backticks (`path/to/file`, or `./name` at the root), or write "Verified by hand: <how>".';

/** A build check problem: a rule, its message, and the criterion it is about when it is about one. */
export interface BuildProblem extends Probe {
  criterion?: string;
}

/** How a criterion stands in the build note. */
export type CriterionStatus = 'missing' | 'not-met' | 'unproven' | 'proven' | 'by-hand';

/** One criterion as checkBuildNote reads the build note for it. */
export interface CriterionRow {
  id: string;
  text: string;
  status: CriterionStatus;
  files: string[];
  byHand: string | null;
}

/** What checkBuildNote reads: spec.md and build-<round>.md (null when absent), the committed files, the round and the diff. */
export interface BuildNoteInput {
  spec?: unknown;
  note?: unknown;
  files?: readonly string[];
  round?: unknown;
  diff?: unknown;
}

/** What checkBuildNote gives: the problems, a row per criterion, the rule anchors, and whether the spec has Boundary probes. */
export interface BuildNoteCheck {
  problems: BuildProblem[];
  rows: CriterionRow[];
  anchors: RuleAnchors;
  specProbes: boolean;
}

/** A build has something to prove only when spec.md exists and has a criterion. Null, or the problem that stops the gate. */
export function checkSpecCriteria(spec: unknown): Probe | null {
  if (typeof spec !== 'string') return { rule: 'spec-missing', message: 'spec.md is missing from the job folder, so the build has nothing to prove.' };
  if (!specCriteria(spec).size) return { rule: 'no-criteria', message: 'spec.md has no numbered acceptance criteria (a "## Acceptance criteria" section with items AC1, AC2, …), so the build has nothing to prove.' };
  return null;
}

/**
 * Does the builder's note account for every acceptance criterion with evidence that exists?
 * spec: spec.md text, or null when absent. note: build-<round>.md text, or null when missing.
 * files: the branch's committed files, repository-relative with forward slashes. round: used in messages.
 * diff: the branch's diff, for the rule anchors it names (lesson L10).
 */
export function checkBuildNote({ spec, note, files = [], round, diff = '' }: BuildNoteInput, cfg: unknown = DEFAULT_CONFIG): BuildNoteCheck {
  const text = typeof spec === 'string' ? spec : '';
  const probes = { anchors: ruleAnchors({ spec: text, diff }, cfg), specProbes: parseBoundaryProbes(text) !== null };
  const specProblem = checkSpecCriteria(spec);
  if (specProblem) return { problems: [specProblem], rows: [], ...probes };
  const criteria = specCriteria(spec);
  const ids = [...criteria.keys()];
  const said = (id: string): string => criteria.get(id) ?? '';
  const missingRows = (): CriterionRow[] => ids.map((id) => ({ id, text: said(id), status: 'missing', files: [], byHand: null }));
  if (note === null || note === undefined) {
    return { problems: [{ rule: 'build-note-missing', message: `build-${round}.md is missing. Write it in the format in the builder instructions.` }], rows: missingRows(), ...probes };
  }
  const beyond = missingProbesBeyond({ spec, text: note, file: `build-${round}.md`, diff }, cfg);
  const section = sectionLines(fenced(note, true), 'Acceptance criteria');
  if (!section) {
    return { problems: [{ rule: 'criteria-section-missing', message: `build-${round}.md has no "## Acceptance criteria" section. Add a "## Acceptance criteria" section with one item for each of ${ids.join(', ')}.` }, ...beyond], rows: missingRows(), ...probes };
  }
  const items = noteItems(section);
  const have = new Set(files);
  const exists = (path: string): boolean => (path.endsWith('/') ? files.some((f) => f.startsWith(path)) : have.has(path));
  const problems: BuildProblem[] = [];
  const rows = ids.map((id): CriterionRow => {
    const text = said(id);
    const mine = items.filter((i) => i.id === id);
    if (!mine.length) {
      problems.push({ rule: 'criterion-unaccounted', message: `${id} has no item in the build note. The spec says: "${text.slice(0, 120)}" Give each criterion its own item; "AC7 to AC10" or "AC11, AC12" counts only for the first id.`, criterion: id });
      return { id, text, status: 'missing', files: [], byHand: null };
    }
    const { cites, how, shortHow, notMet } = itemEvidence(mine);
    if (notMet) {
      problems.push({ rule: 'criterion-not-met', message: `${id} is marked not met. Meet it and cite its evidence; the gate does not pass a criterion that is not met.`, criterion: id });
      return { id, text, status: 'not-met', files: cites, byHand: how };
    }
    const absent = cites.filter((p) => !exists(p));
    for (const p of absent) problems.push({ rule: 'cited-file-missing', message: `${id} cites \`${p}\`, which is not a committed file. Commit it, or cite the right path.`, criterion: id });
    const none = !cites.length && !how;
    if (none) problems.push({ rule: 'no-evidence', message: `${id} has no evidence${shortHow ? ': its "Verified by hand" how needs at least 20 letters' : ''}. ${CITE_HOW}`, criterion: id });
    return { id, text, status: absent.length || none ? 'unproven' : cites.length ? 'proven' : 'by-hand', files: cites, byHand: how };
  });
  for (const id of new Set(items.map((i) => i.id))) {
    if (!criteria.has(id)) problems.push({ rule: 'unknown-criterion', message: `${id} in the build note is not a criterion in the spec. The spec's criteria are ${ids.join(', ')}.`, criterion: id });
  }
  return { problems: [...problems, ...beyond], rows, ...probes };
}

/** What renderEvidence reads: checkBuildNote's result. */
export interface EvidenceInput {
  problems: readonly Probe[];
  rows: readonly CriterionRow[];
  anchors?: RuleAnchors | null;
  specProbes?: boolean;
}

/** The "## Acceptance criteria evidence" section of gate-<round>.md. */
export function renderEvidence({ problems, rows, anchors, specProbes }: EvidenceInput, round: unknown): string {
  const fired = ([['the spec', anchors?.spec], ['the diff', anchors?.diff]] as const)
    .flatMap(([where, a]): [string, readonly string[]][] => (a?.length ? [[where, a]] : []));
  const probeLine = fired.length ? `Rule anchors (lesson L10): ${fired.map(([where, a]) => `${a.join(', ')} from ${where}`).join('; ')}.${anchors?.diff.length && !specProbes ? ' The spec has no Boundary probes section.' : ''}` : '';
  const cell = (s: unknown): string => String(s).replace(/\|/g, '\\|').replace(LINE_BREAKERS, ' ');
  const evidence = (r: CriterionRow): string => (r.files.length ? r.files.map((f) => `\`${f}\``).join(', ') : r.byHand ? `by hand: ${r.byHand}` : '-');
  const body = problems.some((p) => p.rule === 'build-note-missing') ? [`build-${round}.md is missing, so no criterion is accounted for.`]
    : rows.length ? ['| Criterion | Status | Evidence |\n|---|---|---|', ...rows.map((r) => `| ${cell(r.id)} | ${r.status} | ${cell(evidence(r))} |`)] : [];
  const list = problems.map((p) => `- ${p.message}`).join('\n');
  return ['## Acceptance criteria evidence', ...[body.join('\n'), probeLine, list].filter(Boolean).flatMap((part) => ['', part])].join('\n');
}
