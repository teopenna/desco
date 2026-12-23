// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { INVISIBLE, LIST_ITEM, fenced, sectionLines } from '../markdown.mts';
import { NEW_PROBE, commentedLines, probeKey } from '../tables.mts';
import type { CommentableLine } from '../tables.mts';
import { leadWith, probe } from './probe.mts';
import type { Probe, ProbeCheck } from './probe.mts';

// ---------------------------------------------------------------- Root cause (#108)

const ROOT_CAUSE_LABELS = ['Reproduction', 'Cause', 'Why the fix removes it'];
// An item's text, as compared (probeKey) and without one trailing full stop, that says nothing.
const ROOT_CAUSE_PLACEHOLDERS = new Set(['tbd', 'todo', 'n/a', 'none', 'unknown', 'same', 'see above']);
const ROOT_CAUSE_WHY = 'A bug spec names the cause of the bug and why the planned change removes it, not only the symptom.';
const ROOT_CAUSE_SHAPE = 'The section holds three column-0 list items, each once and each saying something: "- Reproduction: <how the bug was reproduced>", "- Cause: <why it happens, in the code>" and "- Why the fix removes it: <why the planned change removes that cause>".';
const ROOT_CAUSE_FORMAT = 'See "Root cause" in .claude/agents/factory-spec.md.';

/** Does an item, the text pieces of its lines, say nothing: no letter or digit, a bare placeholder, or filler? */
function rootCauseEmpty(pieces: readonly string[]): boolean {
  const key = probeKey(pieces.join(' '));
  return !NEW_PROBE.test(key) || ROOT_CAUSE_PLACEHOLDERS.has(key.replace(/\.$/, ''));
}

/**
 * The labelled items of a spec's first "## <heading>" section (#108, #482): null when the spec has no such section,
 * else a Map from each of labels to its items, each item the text pieces of its lines. A label line is a column-0 `-`
 * or `*`, spaces or tabs, then the label (any letter case) between optional bold marks, and a colon. Read as
 * sectionTable reads a spec: a commented line counts as fenced, so it is neither a heading nor a label line; a fence's
 * opening line and a commented line are skipped.
 */
export function labelledItems(spec: string, heading: string, labels: readonly string[]): Map<string, string[][]> | null {
  const pattern = new RegExp(`^[-*][ \\t]+(?:\\*\\*)?(${labels.join('|')})(?:\\*\\*)?:(?:\\*\\*)?`, 'i');
  const byKey = new Map(labels.map((label) => [label.toLowerCase(), label]));
  const marked: CommentableLine[] = commentedLines(fenced(spec.normalize('NFKC').replace(INVISIBLE, ''), true));
  const lines = marked.map((l) => (l.commented ? { ...l, inFence: true } : l));
  const body = sectionLines(lines, heading);
  if (!body) return null;
  const items = new Map(labels.map((label): [string, string[][]] => [label, []]));
  let open: string[] | null = null;
  for (const l of body) {
    if (l.opens || l.commented) continue;
    const label = l.inFence ? null : l.line.match(pattern);
    if (label) {
      open = [l.line.slice(label[0].length)];
      // The pattern matches only one of labels, in any letter case, so its own list is always there.
      items.get(byKey.get((label[1] ?? '').toLowerCase()) ?? '')?.push(open);
    } else if (!l.inFence && LIST_ITEM.test(l.line)) open = null;
    else open?.push(l.line);
  }
  return items;
}

/** The problems of one labelled section's items: a label missing, given twice or saying nothing, each under its rule prefix. */
export function labelProblems(items: Map<string, string[][]>, heading: string, rule: string, format: string, shape: string): Probe[] {
  return [...items].flatMap(([label, found]) => {
    const [only] = found;
    if (!only) return [probe(`${rule}-part-missing`, `The "## ${heading}" section has no "- ${label}:" item. ${shape} ${format}`)];
    if (found.length > 1) return [probe(`${rule}-part-twice`, `The "## ${heading}" section has ${found.length} "- ${label}:" items; give it exactly one. ${format}`)];
    if (rootCauseEmpty(only)) return [probe(`${rule}-part-empty`, `The "- ${label}:" item of the "## ${heading}" section says nothing: write what it asks for, not an empty text, a bare <placeholder> or one of TBD, TODO, n/a, none, unknown, same or see above. ${format}`)];
    return [];
  });
}

/** What stops a bug spec at spec-done (#108): a readable "## Root cause" section with its Reproduction, Cause and Why the fix removes it items, once each and not empty. Nothing for any type but 'bug'. Pure; takes its arguments whole. */
export function missingRootCause(spec: unknown, type: unknown): ProbeCheck {
  if (type !== 'bug') return { problems: [] };
  const missing = { problems: [probe('root-cause-missing', `${ROOT_CAUSE_WHY} Add a "## Root cause" section. ${ROOT_CAUSE_SHAPE} ${ROOT_CAUSE_FORMAT}`)] };
  if (typeof spec !== 'string') return missing;
  const items = labelledItems(spec, 'Root cause', ROOT_CAUSE_LABELS);
  if (!items) return missing;
  const problems = labelProblems(items, 'Root cause', 'root-cause', ROOT_CAUSE_FORMAT, ROOT_CAUSE_SHAPE);
  leadWith(problems, ROOT_CAUSE_WHY);
  return { problems };
}
