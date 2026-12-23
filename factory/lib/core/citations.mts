// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// The citations a review or build note makes (#244): repository paths with an optional line range, and quoted test names.
import { isPlain } from './values.mts';
import { LIST_ITEM, fenced, sectionLines, spanRanges } from './markdown.mts';
import type { FencedLine } from './markdown.mts';

/** A cited path, with the line or range when one is given. */
export interface Citation {
  path: string;
  from?: number;
  to?: number;
}

/** One citation a document makes, with its 1-based line: a review's path, or a build note's change or quoted test. */
export type DocumentCitation =
  | ({ line: number; claim: 'path' } & Citation)
  | { line: number; claim: 'change'; path: string }
  | { line: number; claim: 'test'; path: string; test: string };

/** What job.mjs reads to judge one document's citations: at most `blobs` files, each at most `bytes` long. */
export const CITATION_LIMITS = Object.freeze({ blobs: 20, bytes: 1048576 });

// A finding's location line (REVIEW_CONTRACT.md), shaped as REPEATS_LINE; [\s\S] because a lone CR stays inside its line.
export const WHERE_LINE = /^[ \t]*(?:[-*][ \t]+)?(?:\*\*Where:\*\*|\*\*Where\*\*:|Where:)([\s\S]*)$/i;
// An optional ./, segments joined by /, then an optional :line or :from-to. A segment holds neither / nor :, so no two
// quantifiers compete for a character.
const CITATION = /^(\.\/)?([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)(?::(\d{1,9})(?:-(\d{1,9}))?)?$/;
const CITED_EXTENSION = /^[A-Za-z][A-Za-z0-9]*$/;
const LEAD_MARKS = '(["\'*';
const TRAIL_MARKS = ')]},.;:"\'*';
// A build note's quoted test names straight after a cited file: ("a"), ("a", "b" and "c"), straight or curly quotes.
const TEST_NAMES = / ?\((["“][^"“”]{1,200}["”](?:(?:, and |, | and )["“][^"“”]{1,200}["”])*)\)/y;
const TEST_NAME = /["“]([^"“”]{1,200})["”]/g;

/** A candidate's citation, `{ path, from?, to? }`, or null: a repository path with a folder (or ./) and a file extension. */
export function citationPath(candidate: string): Citation | null {
  const m = CITATION.exec(candidate.replaceAll('\\', '/'));
  if (!m) return null;
  // Group 2 always takes part in a match.
  const path = m[2] ?? '';
  const segments = path.split('/');
  const last = segments.at(-1) ?? '';
  const dot = last.lastIndexOf('.');
  if ((!m[1] && segments.length < 2) || segments.some((s) => s === '.' || s === '..') || dot < 0 || !CITED_EXTENSION.test(last.slice(dot + 1))) return null;
  const lower = path.toLowerCase();
  if (lower.startsWith('factory/jobs/') || lower.startsWith('.factory/')) return null;
  if (m[3] === undefined) return { path };
  const from = Number.parseInt(m[3], 10);
  return { path, from, to: m[4] === undefined ? from : Number.parseInt(m[4], 10) };
}

/** A bare word without the brackets, quotes and emphasis around it, found by scanning in from each end. */
function stripMarks(word: string): string {
  let from = 0;
  let to = word.length;
  while (from < to && LEAD_MARKS.includes(word.charAt(from))) from++;
  while (to > from && TRAIL_MARKS.includes(word.charAt(to - 1))) to--;
  return word.slice(from, to);
}

/** The citations in a piece of text, left to right: whole code spans, and the words between them cut at whitespace. */
export function textCitations(text: string): Citation[] {
  const found: Citation[] = [];
  const words = (from: number, to: number): void => {
    for (const word of text.slice(from, to).split(/\s+/)) {
      const c = word && citationPath(stripMarks(word));
      if (c) found.push(c);
    }
  };
  let from = 0;
  for (const s of spanRanges(text)) {
    words(from, s.at);
    const c = citationPath(s.body.trim());
    if (c) found.push(c);
    from = s.end;
  }
  words(from, text.length);
  return found;
}

/** The lines of a document's first `## <name>` section, each with `n`, its 1-based number in the whole text. */
const numberedSection = (lines: readonly FencedLine[], name: string): (FencedLine & { n: number })[] => sectionLines(lines.map((l, i) => ({ ...l, n: i + 1 })), name) || [];

/** A review's citations: the `Where:` lines below a `### ` finding heading in its first `## Findings` section. */
function reviewCitations(text: string): DocumentCitation[] {
  const found: DocumentCitation[] = [];
  let finding = false;
  for (const { line, inFence, n } of numberedSection(fenced(text), 'Findings')) {
    if (inFence) continue;
    if (line.startsWith('### ')) finding = true;
    const m = finding ? WHERE_LINE.exec(line) : null;
    if (m) for (const c of textCitations(m[1] ?? '')) found.push({ line: n, claim: 'path', ...c });
  }
  return found;
}

/** A build note's claims: each `## What changed` list item's lead span, and the quoted test names after an Acceptance criteria citation. */
function noteCitations(text: string): DocumentCitation[] {
  const lines = fenced(text, true);
  const found: DocumentCitation[] = [];
  for (const { line, inFence, n } of numberedSection(lines, 'What changed')) {
    const item = inFence ? null : LIST_ITEM.exec(line);
    const lead = item && spanRanges(line)[0];
    const c = lead && /^[ \t*]*$/.test(line.slice(item[0].length, lead.at)) && citationPath(lead.body.trim());
    if (c) found.push({ line: n, claim: 'change', path: c.path });
  }
  for (const { line, inFence, n } of numberedSection(lines, 'Acceptance criteria')) {
    if (inFence) continue;
    for (const s of spanRanges(line)) {
      const c = citationPath(s.body.trim());
      if (!c) continue;
      TEST_NAMES.lastIndex = s.end;
      const m = TEST_NAMES.exec(line);
      if (m) for (const [, test] of (m[1] ?? '').matchAll(TEST_NAME)) found.push({ line: n, claim: 'test', path: c.path, test: test ?? '' });
    }
  }
  return found;
}

/**
 * The citations a document makes, in line order and left to right. `document` 'review' gives `{ line, claim: 'path',
 * path, from?, to? }` for each path on a finding's `Where:` line; 'build-note' gives `{ line, claim: 'change', path }`
 * for each `## What changed` list item that starts with a cited path, and `{ line, claim: 'test', path, test }` for each
 * quoted name after an Acceptance criteria citation. `line` is 1-based. Linear in the text; never throws; [] on odd arguments.
 */
export function documentCitations(arg: unknown): DocumentCitation[] {
  try {
    if (!isPlain(arg)) return [];
    const { document, text } = arg;
    if (typeof text !== 'string') return [];
    if (document === 'review') return reviewCitations(text);
    return document === 'build-note' ? noteCitations(text) : [];
  } catch {
    return [];
  }
}
