// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { isObject } from '../values.mts';
import { CRITERION_ITEM, INVISIBLE, fenced, sectionLines, spanRanges } from '../markdown.mts';
import { commentedLines } from '../tables.mts';
import type { CommentableLine } from '../tables.mts';
import { codeSpans } from './code-spans.mts';
import { probe } from './probe.mts';
import type { Probe, ProbeCheck } from './probe.mts';

// ---------------------------------------------------------------- fixtures written out (lesson L104) and fresh test names (lesson L121)

// A fixture name: upper case, digits and underscores, at least three characters, with a digit or an underscore or at
// least five characters, so short words such as JSON or HTTP in a code span are not taken for fixtures.
const FIXTURE_NAME = /^[A-Z][A-Z0-9_]{2,}$/;
const fixtureLike = (name: string): boolean => FIXTURE_NAME.test(name) && !/^AC\d+$/.test(name) && (/[\d_]/.test(name) || name.length >= 5) && !FIXTURE_WORDS.has(name);
const FIXTURE_WORDS = new Set(['RESULT', 'README', 'LICENSE', 'CHANGELOG', 'AGENTS', 'CLAUDE', 'LESSONS', 'DESIGN', 'CONTEXT', 'CONSTRAINTS', 'NEXT', 'TRACKING', 'DONE', 'BLOCKED', 'FAILED', 'PASSED', 'SKIPPED', 'RAN_BOTH', 'TODO', 'FIXME']);

/** A unit of a spec section that cites names: its id (a criterion's, or what it is) and its text. */
export interface CitingUnit {
  id: string;
  text: string;
}

/**
 * What stops a spec for lesson L104: a fixture that two or more units (an acceptance criterion, with its continuation
 * lines, or a Boundary probes row) cite by name in a code span, but that no fenced block in the spec writes out. A block
 * is a fixture's when the last non-blank line above its fence is the name alone, as a heading, in bold or a code span,
 * or followed by a colon. `defined(name)` says whether the repository already defines the name (a test constant, say),
 * which exempts it. Pure apart from `defined`; never throws.
 */
export function missingFixtures(spec: unknown, defined: (name: string) => unknown = () => false): ProbeCheck {
  if (typeof spec !== 'string') return { problems: [] };
  const lines = fenced(spec, true);
  const written = new Set<string>();
  lines.forEach((l, i) => {
    if (!l.opens) return;
    let j = i - 1;
    while (j >= 0 && !lines[j]?.line.trim()) j--;
    const above = lines[j];
    if (j < 0 || !above || above.inFence) return;
    const head = above.line.replace(/^#+\s*/, '').replace(/[*`:]/g, '').trim();
    if (FIXTURE_NAME.test(head)) written.add(head);
  });
  // Each citing unit: an acceptance criterion (its item and the lines up to the next item) or one Boundary probes row.
  const units: CitingUnit[] = [];
  let unit: CitingUnit | null = null;
  let section = '';
  for (const l of lines) {
    if (l.inFence) continue;
    const heading = /^##\s+(.*?)\s*$/.exec(l.line);
    // Group 1 always takes part in a match.
    if (heading) { section = (heading[1] ?? '').toLowerCase(); unit = null; continue; }
    if (section === 'acceptance criteria') {
      const id = CRITERION_ITEM.exec(l.line)?.[1];
      if (id) units.push(unit = { id: id.toUpperCase(), text: l.line });
      else if (unit) unit.text += `\n${l.line}`;
    } else if (section === 'boundary probes' && l.line.trimStart().startsWith('|')) {
      units.push({ id: 'a Boundary probes row', text: l.line });
    }
  }
  const citers = new Map<string, string[]>();
  for (const u of units) {
    for (const s of spanRanges(u.text.replace(/\n/g, ' '))) {
      const name = s.body.trim();
      if (!fixtureLike(name)) continue;
      let ids = citers.get(name);
      if (!ids) citers.set(name, ids = []);
      if (!ids.includes(u.id)) ids.push(u.id);
    }
  }
  const problems: Probe[] = [];
  for (const [name, ids] of citers) {
    if (ids.length < 2 || written.has(name)) continue;
    let known = false;
    try { known = Boolean(defined(name)); } catch { /* an unreadable repository exempts nothing */ }
    if (!known) problems.push(probe('fixture-not-written', `Fixture ${name} is cited by ${ids.join(', ')} but not written out in full under its name: put the name alone on the line above a fenced block holding the whole fixture (title, every section, blank lines), and let the rows state only what they change in it.`));
  }
  return { problems };
}

/**
 * What stops a spec for lesson L121: a top-level `const` a fenced block of the spec declares that a test file the spec
 * names already declares, which would be a SyntaxError. `files` is [{ path, text }] of the test files the spec names
 * (paths under test/). A block line identical to the file's own line is a quote of existing code, not a new name.
 * Pure; never throws.
 */
export function missingFreshTestNames(spec: unknown, files: unknown = []): ProbeCheck {
  if (typeof spec !== 'string' || !Array.isArray(files)) return { problems: [] };
  const declared = new Map<string, string>();
  for (const l of fenced(spec, true)) {
    const name = l.inFence && !l.opens ? /^const ([A-Za-z_$][\w$]*)\s*=/.exec(l.line)?.[1] : null;
    if (name && !declared.has(name)) declared.set(name, l.line.trim());
  }
  const problems: Probe[] = [];
  const list: unknown[] = files;
  for (const f of list) {
    if (!isObject(f)) continue;
    const path = f.path;
    if (typeof path !== 'string') continue;
    const text = f.text;
    if (typeof text !== 'string') continue;
    text.split(/\r?\n/).forEach((line, i) => {
      const name = /^const ([A-Za-z_$][\w$]*)[ =]/.exec(line)?.[1];
      if (name && declared.has(name) && declared.get(name) !== line.trim()) {
        problems.push(probe('test-name-taken', `${path} already declares const ${name} at line ${i + 1}; rename the spec's ${name}, since a second top-level const is a SyntaxError.`));
      }
    });
  }
  return { problems };
}

/**
 * The files a spec's first "## Tests that change" section names (#486): each code span in it, outside code blocks and
 * HTML comments, that reads as a relative file path (a slash or a dot, no spaces), with a trailing `:line` or
 * `:from-to` dropped, each once, in order. [] for anything but a string, or a spec without the section.
 */
export function testImpactFiles(spec: unknown): string[] {
  if (typeof spec !== 'string') return [];
  const marked: CommentableLine[] = commentedLines(fenced(spec.normalize('NFKC').replace(INVISIBLE, ''), true));
  const lines = marked.map((l) => (l.commented ? { ...l, inFence: true } : l));
  const body = sectionLines(lines, 'Tests that change');
  if (!body) return [];
  const paths = body.filter((l) => !l.inFence).flatMap((l) => codeSpans(l.line))
    .map((span) => span.body.trim().replace(/:\d+(?:-\d+)?$/, '').replace(/^\.\//, ''))
    .filter((p) => p && !/\s/.test(p) && /[/.]/.test(p));
  return [...new Set(paths)];
}

/** The test files a spec names (`test/...` paths ending in .mjs, .js, .cjs or .ts), each once, in order. */
export function specTestPaths(spec: unknown): string[] {
  if (typeof spec !== 'string') return [];
  return [...new Set([...spec.matchAll(/(?<![\w./-])test\/[\w./-]+\.(?:mjs|cjs|js|ts)\b/g)].map((m) => m[0]))];
}
