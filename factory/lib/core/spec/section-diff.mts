// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { isPlain } from '../values.mts';
import { specSections } from '../markdown.mts';
import type { SpecSection } from '../markdown.mts';
import { spanBodies } from './code-spans.mts';

// ---------------------------------------------------------------- the round 2+ spec check's scope (#254)

/** The lines of `lines` left once each line of `other` has matched one equal line, earliest occurrences first. */
function unmatchedLines(lines: readonly string[], other: readonly string[]): string[] {
  const left = new Map<string, number>();
  for (const l of other) left.set(l, (left.get(l) ?? 0) + 1);
  return lines.filter((l) => {
    const n = left.get(l) ?? 0;
    if (n) left.set(l, n - 1);
    return !n;
  });
}

const pushAll = (list: string[], more: readonly string[]): void => { for (const x of more) list.push(x); };
const sameLines = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((l, i) => l === b[i]);

/** One section specSectionDiff lists: its key, whether it was added, changed or removed, and how many lines each way. */
export interface SectionChange {
  key: string;
  status: 'added' | 'changed' | 'removed';
  added: number;
  removed: number;
}

/** What specSectionDiff gives. */
export interface SectionDiff {
  changed: SectionChange[];
  fraction: { unmatched: number; larger: number } | null;
  changedLines: string[];
  sections: number;
  problems: string[];
}

/**
 * Which `##`/`###` sections of a spec differ between two texts, and what share of its lines changed:
 * `{ changed, fraction, changedLines, sections, problems }`. Lines are matched as multisets, so the work is linear.
 * `changed` lists `{ key, status, added, removed }` in the current text's order, then the removed sections;
 * `changedLines` holds the lines those entries count, from which touchedSections takes identifiers.
 * `problems` names rules: unreadable, unclosed-fence, duplicate-heading, empty-spec or error. Pure; never throws.
 */
export function specSectionDiff(previous: unknown, current: unknown): SectionDiff {
  const none = (problems: string[]): SectionDiff => ({ changed: [], fraction: null, changedLines: [], sections: 0, problems });
  try {
    const parsed = [previous, current].map((text) => (typeof text === 'string' ? specSections(text) : null));
    const problems = [...new Set(parsed.flatMap((p) => (p ? p.problems : ['unreadable'])))];
    const [before, after] = parsed;
    // An unreadable text is a problem, so both are read past this point.
    if (problems.length || !before || !after) return none(problems);
    const old = new Map(before.sections.map((s) => [s.key, s]));
    const kept = new Set(after.sections.map((s) => s.key));
    const changed: SectionChange[] = [];
    const changedLines: string[] = [];
    const whole = (s: SpecSection): string[] => (s.heading === null ? s.body : [s.heading, ...s.body]);
    for (const s of after.sections) {
      const was = old.get(s.key);
      if (!was) {
        const lines = whole(s);
        changed.push({ key: s.key, status: 'added', added: lines.length, removed: 0 });
        pushAll(changedLines, lines);
      } else if (!sameLines(was.body, s.body)) {
        const added = unmatchedLines(s.body, was.body);
        const removed = unmatchedLines(was.body, s.body);
        changed.push({ key: s.key, status: 'changed', added: added.length, removed: removed.length });
        pushAll(changedLines, added);
        pushAll(changedLines, removed);
      }
    }
    for (const s of before.sections.filter((s) => !kept.has(s.key))) {
      const lines = whole(s);
      changed.push({ key: s.key, status: 'removed', added: 0, removed: lines.length });
      pushAll(changedLines, lines);
    }
    const larger = Math.max(before.lines.length, after.lines.length);
    const shared = after.lines.length - unmatchedLines(after.lines, before.lines).length;
    return { changed, fraction: { unmatched: larger - shared, larger }, changedLines, sections: after.sections.length, problems: [] };
  } catch {
    return none(['error']);
  }
}

// An id such as AC2, S1, Q1.2 or AC9a, standing alone; and the word tokens identifiers and sections are compared in.
const ID_SHAPE = /(?<![\p{L}\p{N}_])[A-Z]{1,3}\d+(?:\.\d+)*[a-z]?(?![\p{L}\p{N}_])/gu;
const WORD_TOKEN = /[\p{L}\p{N}_]+/gu;
const ID_TOKENS = 8;
export const tokensOf = (text: string): string[] => text.toLowerCase().match(WORD_TOKEN) ?? [];

/** One section touchedSections finds: its key and the identifiers that touch it. */
export interface TouchedSection {
  key: string;
  by: string[];
}

/** What touchedSections gives. */
export interface TouchedSections {
  touched: TouchedSection[];
  problems: string[];
}

const allStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((l) => typeof l === 'string');

/**
 * The sections of `current` that specSectionDiff did not list as changed but that name an identifier from its
 * `changedLines` (an inline code span's body, or an id such as AC2): `{ touched, problems }`, touched being
 * `{ key, by }` in the spec's order, `by` in the order the identifiers were found. An identifier matches a run of
 * whole word tokens, ignoring case, so `ac2` never matches inside `ac20`. Pure; never throws.
 */
export function touchedSections(diff: unknown, current: unknown): TouchedSections {
  const none = (problems: string[]): TouchedSections => ({ touched: [], problems });
  try {
    if (!isPlain(diff)) return none(['error']);
    const { changed, changedLines } = diff;
    if (!Array.isArray(changed) || !allStrings(changedLines)) return none(['error']);
    if (typeof current !== 'string') return none(['unreadable']);
    const { sections, problems } = specSections(current);
    if (problems.length) return none(problems);
    const ids = new Map<string, number>();
    const add = (text: string): void => {
      const id = tokensOf(text).slice(0, ID_TOKENS).join(' ');
      if (id && !ids.has(id)) ids.set(id, ids.size);
    };
    for (const line of changedLines) {
      for (const body of spanBodies(line)) add(body);
      for (const m of line.matchAll(ID_SHAPE)) add(m[0]);
    }
    const skip = new Set(changed.filter(isPlain).map((c) => c.key));
    const touched: TouchedSection[] = [];
    for (const s of ids.size ? sections : []) {
      if (skip.has(s.key)) continue;
      const tokens = (s.heading === null ? s.body : [s.heading, ...s.body]).flatMap(tokensOf);
      const by = new Set<string>();
      for (const [i, token] of tokens.entries()) {
        let window = token;
        for (let w = 1; ; w++) {
          if (ids.has(window)) by.add(window);
          if (w === ID_TOKENS || i + w === tokens.length) break;
          window = `${window} ${tokens[i + w]}`;
        }
      }
      if (by.size) touched.push({ key: s.key, by: [...by].sort((a, b) => (ids.get(a) ?? 0) - (ids.get(b) ?? 0)) });
    }
    return { touched, problems: [] };
  } catch {
    return none(['error']);
  }
}
