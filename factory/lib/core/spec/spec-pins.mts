// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { fenced } from '../markdown.mts';
import type { FencedLine } from '../markdown.mts';
import { tableCells } from '../tables.mts';
import { probe } from './probe.mts';
import type { Probe, ProbeCheck } from './probe.mts';

// ---------------------------------------------------------------- what a spec pins (lessons L52, L116, L107, L106, L50, L70)

const CRITERION_ID = /\bAC\d+[a-z]?\b/;

/** The units of the spec's named `## ` section outside code blocks: list items and table rows with their continuation lines. */
export function sectionUnits(lines: readonly FencedLine[], name: string): { text: string }[] {
  const units: { text: string }[] = [];
  let unit: { text: string } | null = null;
  let keep = false;
  for (const l of lines) {
    if (l.inFence) continue;
    const heading = /^##\s+(.*?)\s*$/.exec(l.line);
    // Group 1 always takes part in a match.
    if (heading) { keep = (heading[1] ?? '').toLowerCase() === name; unit = null; continue; }
    if (!keep) continue;
    if (!l.line.trim()) { unit = null; continue; }
    if (/^\s*(?:[-*]|\d+[.)])\s|^\s*\|/.test(l.line) || !unit) units.push(unit = { text: l.line });
    else unit.text += ` ${l.line.trim()}`;
  }
  return units;
}

export const isSeparator = (row: string): boolean => /^\s*\|[\s|:-]+\|?\s*$/.test(row);
// A meaning change: the Plan or a criterion says what a field, fact or label now means, counts or holds.
const MEANING_CHANGE = /\b(?:now (?:means|counts|holds|lists|includes|covers)|(?:changes?|redefines?) (?:the |its )?(?:meaning|semantics)|no longer (?:means|counts|holds|lists|includes|covers))\b/i;
const LIST_RETURN = /`([A-Za-z_$][\w$]*)\([^`]*\)`[^.\n]*\b(?:returns?|renders?|gives) (?:an? )?(?:array|list)\b/gi;

/**
 * What stops a spec for six habits of a spec that pins its rules (each a rule of its own):
 * - L52 `rival-unpinned`: a "## Decisions that are hard to reverse" row whose Chosen and Rejected cells both call a
 *   function in a code span (one method over another) cites no criterion that tells the two methods apart.
 * - L116 `restated-uncited`: a quoted message of 30 or more characters a criterion pins, restated in a Plan step, a
 *   Decisions row or an I/O trace step that cites no criterion.
 * - L107 `list-shape-missing`: a function the Plan or a criterion says returns or renders a list, with no criterion
 *   naming it that states the order, the result for no items, and two items with their separator.
 * - L106 `comment-impact-missing`: a Plan or criterion that changes what something means, with no criterion naming the
 *   doc comment that must change.
 * - L50 `reader-reuse-missing`: a Plan that reads items under a Markdown heading (sectionLines, list items under a
 *   heading) without naming fenced(text, true), commentedLines and grillItems as what it reuses or departs from.
 * - L70 `red-probe-unlisted`: a Boundary probes row that calls a function the Plan adds and the base does not export
 *   (`baseExports`, a Set; null skips the rule), when Plan step 1 does not list it among the red tests.
 * Pure; never throws.
 */
export function missingSpecPins(spec: unknown, baseExports: unknown = null): ProbeCheck {
  if (typeof spec !== 'string') return { problems: [] };
  const lines = fenced(spec, true);
  const criteria = sectionUnits(lines, 'acceptance criteria').filter((u) => CRITERION_ID.test(u.text));
  const plan = sectionUnits(lines, 'plan');
  const decisions = sectionUnits(lines, 'decisions that are hard to reverse');
  const planText = plan.map((u) => u.text).join('\n');
  const claimed = `${planText}\n${criteria.map((u) => u.text).join('\n')}`;
  const problems: Probe[] = [];

  const rows = decisions.filter((u) => u.text.trimStart().startsWith('|'));
  const top = rows[0];
  const head = top ? tableCells(top.text).map((c) => c.toLowerCase()) : [];
  const rejected = head.findIndex((c) => c.startsWith('rejected'));
  const chosen = head.findIndex((c) => c.startsWith('chosen') || c.startsWith('choice'));
  // A method picked over a method: both cells call a function in a code span.
  const calls = (cell = ''): boolean => /`[A-Za-z_$][\w$.]*\([^`]*\)`/.test(cell);
  if (rejected >= 0 && chosen >= 0) {
    rows.slice(1).filter((r) => !isSeparator(r.text)).forEach((r, i) => {
      const cells = tableCells(r.text);
      const cell = cells[rejected] ?? '';
      if (calls(cell) && calls(cells[chosen]) && !CRITERION_ID.test(r.text)) {
        problems.push(probe('rival-unpinned', `Lesson L52: Decisions row ${i + 1} rejects ${cell.slice(0, 60)} but names no criterion it would fail: cite an AC whose fixture the chosen and rejected methods decide differently, with both values stated.`));
      }
    });
  }

  const pinned = new Map<string, string>();
  // Each criterion holds an id, and group 1 always takes part in a match.
  for (const c of criteria) for (const m of c.text.matchAll(/"([^"]{30,})"/g)) pinned.set(m[1] ?? '', c.text.match(CRITERION_ID)?.[0] ?? '');
  const restating: [string, { text: string }[]][] = [['Plan', plan], ['Decisions', decisions], ['I/O trace', sectionUnits(lines, 'i/o trace')]];
  for (const [section, units] of restating) {
    for (const u of units) {
      if (CRITERION_ID.test(u.text)) continue;
      const hit = [...pinned].find(([value]) => u.text.includes(value));
      if (hit) problems.push(probe('restated-uncited', `Lesson L116: a ${section} line restates "${hit[0].slice(0, 50)}", which ${hit[1]} pins, without citing it: cite ${hit[1]} instead, so the two cannot drift apart.`));
    }
  }

  const shapes: [RegExp, string][] = [[/\border\b|\bsorted\b|\bfirst\b/i, 'its order'], [/\bempty\b|\bno items\b|\b0 items\b|\[\]/i, 'its result for no items'], [/\btwo\b|\b2 items\b|\bseparat/i, 'two items with the separator']];
  // Group 1 always takes part in a match.
  for (const name of new Set([...claimed.matchAll(LIST_RETURN)].map((m) => m[1] ?? ''))) {
    const said = criteria.filter((c) => c.text.includes(name)).map((c) => c.text).join(' ');
    const missing = shapes.filter(([re]) => !re.test(said)).map(([, what]) => what);
    if (missing.length) problems.push(probe('list-shape-missing', `Lesson L107: ${name} returns or renders a list, but no criterion naming it states ${missing.join(', ')}.`));
  }

  const meaning = claimed.match(MEANING_CHANGE);
  if (meaning && !criteria.some((c) => /\bcomment\b/i.test(c.text))) {
    problems.push(probe('comment-impact-missing', `Lesson L106: the spec changes what something means ("${meaning[0]}"): grep the code for doc comments naming it and give each one's new text in a criterion.`));
  }

  if (/\bsectionLines\b|\b(?:list )?items under (?:the |a |its |each )?(?:`?#|heading)/i.test(planText) && !['fenced(', 'commentedLines', 'grillItems'].every((n) => spec.includes(n))) {
    problems.push(probe('reader-reuse-missing', 'Lesson L50: the Plan reads items under a Markdown heading: name fenced(text, true), commentedLines and grillItems\' continuation and blank-line rule as what it reuses, or say in a Decisions row why it departs from each.'));
  }

  if (baseExports instanceof Set) {
    const stepOne = plan.find((u) => /^\s*1[.)]\s/.test(u.text))?.text ?? '';
    // Group 1 always takes part in a match.
    const planned = new Set([...planText.matchAll(/\b([A-Za-z_$][\w$]*)\(/g)].map((m) => m[1] ?? ''));
    for (const row of sectionUnits(lines, 'boundary probes').filter((u) => u.text.trimStart().startsWith('|') && !isSeparator(u.text))) {
      for (const name of new Set([...row.text.matchAll(/\b([A-Za-z_$][\w$]*)\(/g)].map((m) => m[1] ?? ''))) {
        if (planned.has(name) && !baseExports.has(name) && !stepOne.includes(name)) {
          problems.push(probe('red-probe-unlisted', `Lesson L70: a Boundary probes row uses ${name}, which the base does not export yet, so it is red before the fix; list it in Plan step 1's red set.`));
        }
      }
    }
  }
  return { problems };
}

/** The names a core.mts source exports: `export function|const|class <name>` and each name of an `export { ... }` list. */
export function exportedNames(source: unknown): Set<string> | null {
  if (typeof source !== 'string') return null;
  // Group 1 always takes part in a match, and a split always has a last piece.
  const names = new Set([...source.matchAll(/^export (?:async )?(?:function\*?|const|let|class) ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1] ?? ''));
  for (const block of source.matchAll(/^export \{([^}]*)\}/gm)) for (const n of (block[1] ?? '').split(',')) if (n.trim()) names.add(n.trim().split(/\s+as\s+/).pop() ?? '');
  return names;
}
