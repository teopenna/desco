// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { DEFAULT_CONFIG } from '../config/index.mts';
import { isPlain } from '../values.mts';
import { CRITERION_ITEM, INDENTED, INVISIBLE, fenced, letters, sectionLines } from '../markdown.mts';
import { commentedLines, probeKey } from '../tables.mts';
import type { CommentableLine } from '../tables.mts';
import { spanBodies } from './code-spans.mts';
import { leadWith, probe } from './probe.mts';
import type { Probe } from './probe.mts';
import { NONE_WHERE } from './table-rows.mts';

// ---------------------------------------------------------------- Known gaps (lesson L119)

const KNOWN_GAPS_FORMAT = 'See "Known gaps" in .claude/agents/factory-spec.md.';
const KNOWN_GAPS_SECTIONS = ['Out of scope', 'Assumptions'];
// In an item's KEY: the opt-out, with no letter or digit directly before it.
const NO_GAP = /(?<![\p{L}\p{N}])no gap:/u;
// In a criterion's KEY: the two words, with no letter or digit on either side.
const KNOWN_GAPS_WORDS = /(?<![\p{L}\p{N}])known gaps(?![\p{L}\p{N}])/u;
// A heading at level three to six, which ends a paragraph and closes the open item.
const SUB_HEADING = /^#{3,6}(?:[ \t]|$)/;
const KG_CONTROL = new RegExp(LINE_BREAKERS.source);
const WORD_RUN = /[\p{L}\p{N}]+/gu;
// The item reader's list marker: `-`, `*`, or digits and a full stop, then a space or a tab.
const KG_MARKER = /^(?:[-*]|\d+\.)[ \t]/;
const KG_QUOTE = "quote the bullet's text in a code span of at least 20 letters";
const FIRST_WORDS = 8;

/** SPACED: each LINE_BREAKERS character becomes one space, so none of them joins two words. */
const kgSpaced = (text: string): string => text.replace(LINE_BREAKERS, ' ');
/** KEY: the SPACED text as a probe Input is compared. */
const kgKey = (text: string): string => probeKey(kgSpaced(text));
/** BARE: the SPACED text without its leading white space, its leading list marker and the spaces after that. */
const kgBare = (text: string): string => kgSpaced(text).trimStart().replace(/^(?:[-*]|\d+\.) +/, '');

/** A relative path with no control character and no `..` segment. */
const usablePath = (path: unknown): path is string => typeof path === 'string' && path !== '' && !KG_CONTROL.test(path) && !/^[\\/]/.test(path)
  && !/^[A-Za-z]:/.test(path) && !path.split(/[\\/]/).includes('..');

/** The document whose "## Known gaps" section records a spec's limits: cfg.probes.knownGaps when it is a usable path, else null. Pure; never throws; reads each field once. */
export function knownGapsPath(cfg: unknown): string | null {
  try {
    if (!isPlain(cfg)) return null;
    const probes = cfg.probes;
    if (!isPlain(probes)) return null;
    const path = probes.knownGaps;
    return usablePath(path) ? path : null;
  } catch {
    return null;
  }
}

/** A line as the Known gaps check reads it: a commented line reads as fenced, and `at` is its place in the text. */
interface KnownGapsLine extends CommentableLine {
  at: number;
}

/** One Out of scope or Assumptions item: where it starts, its section, and its text. */
interface GapItem {
  at: number;
  section: string;
  text: string;
}

/** The lines as sectionTable reads them, each with its place `at`; a commented line reads as fenced and keeps `commented`. */
function knownGapsLines(text: string): KnownGapsLine[] {
  // commentedLines sets `commented` on every line, true or false.
  const marked: CommentableLine[] = commentedLines(fenced(text.normalize('NFKC').replace(INVISIBLE, ''), true));
  return marked.map((l, at) => ({ ...l, at, inFence: l.inFence || l.commented === true }));
}

/** The items of one section's lines (lesson L119): `{ at, section, text }`, dropping those that are none or name nothing. */
function knownGapsItems(body: readonly KnownGapsLine[], section: string): GapItem[] {
  const items: { at: number; lines: string[] }[] = [];
  let item: { at: number; lines: string[] } | null = null;
  let blank = false;
  const open = (l: KnownGapsLine): { at: number; lines: string[] } => {
    const made = { at: l.at, lines: [l.line] };
    items.push(made);
    return made;
  };
  for (const l of body) {
    if (l.commented) continue;
    if (l.inFence) {
      if (item) item.lines.push(l.line); else item = open(l);
    } else if (!l.line.trim() || SUB_HEADING.test(l.line)) {
      blank = true;
      if (SUB_HEADING.test(l.line)) item = null;
      continue;
    } else if (KG_MARKER.test(l.line)) {
      item = open(l);
    } else if (item && (INDENTED.test(l.line) || !blank)) {
      item.lines.push(l.line);
    } else {
      item = open(l);
    }
    blank = false;
  }
  return items.map(({ at, lines }) => ({ at, section, text: lines.join('\n') })).filter(({ text }) => {
    const key = probeKey(kgBare(text));
    return !NONE_WHERE.has(key) && /[\p{L}\p{N}]/u.test(key);
  });
}

/** The spec's criteria for the Known gaps check: id (upper case) to its read lines; the first criterion with an id wins. */
function knownGapsCriteria(lines: readonly KnownGapsLine[]): Map<string, KnownGapsLine[]> {
  const criteria = new Map<string, KnownGapsLine[]>();
  let current: KnownGapsLine[] | null = null;
  for (const l of sectionLines(lines, 'Acceptance criteria') || []) {
    if (l.commented) continue;
    const m = !l.inFence && l.line.match(CRITERION_ITEM);
    if (m) {
      // A later criterion with a kept id is read, so its lines end nothing, but it is never stored.
      current = [l];
      // CRITERION_ITEM always captures the id.
      const id = (m[1] ?? '').toUpperCase();
      if (!criteria.has(id)) criteria.set(id, current);
    } else if (current && (l.inFence || !l.line.trim() || INDENTED.test(l.line))) {
      current.push(l);
    } else {
      current = null;
    }
  }
  return criteria;
}

/** What a criterion lacks to record a limit: the path, the words Known gaps, a quote of at least 20 letters. */
function criterionLacks(lines: readonly KnownGapsLine[], path: string): string[] {
  const lacks: string[] = [];
  if (!lines.some((l) => l.line.includes(path))) lacks.push(`name ${path}`);
  if (!KNOWN_GAPS_WORDS.test(kgKey(lines.map((l) => l.line).join('\n')))) lacks.push('say Known gaps');
  if (!lines.some((l) => !l.inFence && spanBodies(l.line).some((b) => b.trim() !== path && letters(b) >= 20))) lacks.push(KG_QUOTE);
  return lacks;
}

/** An item's first eight words, from its BARE text, with ` ...` when there were more. */
function firstWords(text: string): string {
  const words = kgBare(text).trim().split(/\s+/);
  return words.slice(0, FIRST_WORDS).join(' ') + (words.length > FIRST_WORDS ? ' ...' : '');
}

const andList = (parts: readonly string[]): string | undefined => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]);

/** The one problem of an item, or null when it is covered. `qualify(id)` gives what a criterion lacks, cached. */
function knownGapsProblem({ section, text }: GapItem, ids: Map<string, string>, qualify: (id: string) => string[], path: string): Probe | null {
  const key = kgKey(text);
  const opt = NO_GAP.exec(key);
  if (opt && letters(key.slice(opt.index + opt[0].length)) >= 20) return null;
  let first: string | null = null;
  for (const [run] of key.matchAll(WORD_RUN)) {
    const id = ids.get(run);
    if (id === undefined) continue;
    if (!qualify(id).length) return null;
    first = first ?? id;
  }
  const item = `The ${section} item "${firstWords(text)}"`;
  if (opt) return probe('known-gaps-no-reason', `${item} says no gap: but gives the reason in fewer than 20 letters. Give the reason in at least 20 letters, or cite an acceptance criterion that quotes the limit's Known gaps bullet. ${KNOWN_GAPS_FORMAT}`);
  if (first) return probe('known-gaps-criterion-unqualified', `${item} cites ${first}, which does not ${andList(qualify(first))}. A criterion that records a limit names ${path}, says Known gaps and quotes the bullet's text in a code span of at least 20 letters. ${KNOWN_GAPS_FORMAT}`);
  return probe('known-gaps-uncovered', `${item} records a limit with no Known gaps bullet. Cite an acceptance criterion that names ${path}, says Known gaps and quotes the bullet's text in a code span of at least 20 letters, or write no gap: and the reason in at least 20 letters. ${KNOWN_GAPS_FORMAT}`);
}

/** What missingKnownGaps gives: the first words of each item, and the problems. */
export interface KnownGapsCheck {
  items: string[];
  problems: Probe[];
}

/**
 * What stops this spec at spec-done for lesson L119: nothing unless knownGapsPath(cfg) is a path and arg.design, that
 * file's text, has a ## Known gaps heading. Pure; never throws (a throw while reading gives the silent result); takes its arguments whole.
 * arg: { spec, design }. Returns `{ items, problems }`: the first words of each Out of scope and Assumptions item, and one problem at most per item.
 */
export function missingKnownGaps(arg: unknown, cfg: unknown = DEFAULT_CONFIG): KnownGapsCheck {
  try {
    const path = knownGapsPath(cfg);
    if (path === null || !isPlain(arg)) return { items: [], problems: [] };
    const spec = arg.spec;
    const design = arg.design;
    if (typeof spec !== 'string' || typeof design !== 'string' || !sectionLines(knownGapsLines(design), 'Known gaps')) return { items: [], problems: [] };
    const lines = knownGapsLines(spec);
    const items = KNOWN_GAPS_SECTIONS.flatMap((name) => knownGapsItems(sectionLines(lines, name) || [], name)).sort((a, b) => a.at - b.at);
    const criteria = knownGapsCriteria(lines);
    const ids = new Map([...criteria.keys()].map((id) => [probeKey(id), id]));
    const lacks = new Map<string, string[]>();
    // Each id comes from criteria, so its lines are always there.
    const qualify = (id: string): string[] => {
      let found = lacks.get(id);
      if (!found) lacks.set(id, found = criterionLacks(criteria.get(id) ?? [], path));
      return found;
    };
    const problems = items.map((item) => knownGapsProblem(item, ids, qualify, path)).filter((p): p is Probe => p !== null);
    leadWith(problems, `Lesson L119: each limit a spec accepts gets a bullet under "## Known gaps" in ${path}, quoted in an acceptance criterion, or says why it is no gap.`);
    return { items: items.map((item) => firstWords(item.text)), problems };
  } catch {
    return { items: [], problems: [] };
  }
}
