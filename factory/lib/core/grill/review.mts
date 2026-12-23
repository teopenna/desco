// Part of factory/lib/core.mts: the grill area (#578), whose public names grill/index.mts lists.
// A review file: its heading's verdict, what stops it being recorded, and its findings.
// Callers import from core.mts, not from here.
import { fenced, sectionLines } from '../markdown.mts';
import { WHERE_LINE, textCitations } from '../citations.mts';
import { markerValue, repeatsValue } from '../grill-file.mts';
import type { Citation } from '../citations.mts';
import type { FencedLine } from '../markdown.mts';
import type { Probe } from '../spec/index.mts';

/** PASS or FAIL ending a review's first "# " line outside a fence, lower-cased, or null. Trailing white space and `*`
 * are dropped by a loop walking back from the line's end, so the time is linear in the line's length. */
export function headingVerdict(lines: readonly FencedLine[]): string | null {
  const line = lines.find((l) => !l.inFence && l.line.startsWith('# '))?.line;
  if (!line) return null;
  let end = line.length;
  while (end > 0 && /[\s*]/.test(line.charAt(end - 1))) end--;
  return /\b(PASS|FAIL)$/i.exec(line.slice(0, end))?.[1]?.toLowerCase() ?? null;
}

/** What is wrong with recording `verdict` ('pass' or 'fail') for this review file. Empty means it may be recorded. */
export function checkReview(text: unknown, verdict: unknown): Probe[] {
  const lines = fenced(text);
  const problems: Probe[] = [];
  const word = headingVerdict(lines);
  if (!word) problems.push({ rule: 'heading-without-verdict', message: 'The review\'s first "# " heading must end in PASS or FAIL.' });
  else if (word !== verdict) problems.push({ rule: 'verdict-contradicts-heading', message: `The review's heading says ${word.toUpperCase()}, but the verdict being recorded is ${verdict}.` });
  const checked = sectionLines(lines, 'What I checked');
  if (!checked || !checked.some((l) => !l.line.startsWith('RESULT:') && /[A-Za-z]/.test(l.line))) {
    problems.push({ rule: 'nothing-checked', message: 'The review has no "## What I checked" section with anything in it. Say what was read and run.' });
  }
  if (verdict !== 'fail') return problems;
  const findings = reviewFindings(text);
  if (!findings.length) problems.push({ rule: 'fail-without-findings', message: 'A FAIL review needs at least one finding under "## Findings": a "### " heading with a "Repeats:" line.' });
  for (const f of findings) {
    if (f.repeats === null) problems.push({ rule: 'finding-without-repeats', message: `Finding ${f.n} under "## Findings" has no readable "Repeats:" marker (yes or no).` });
  }
  return problems;
}

// A finding's marker line (REVIEW_CONTRACT.md): `- **Repeats:** no`, `**Repeats**: yes, <note>` or `Repeats: no`.
const REPEATS_LINE = /^[ \t]*(?:[-*][ \t]+)?(?:\*\*Repeats:\*\*|\*\*Repeats\*\*:|Repeats:)(.*)$/i;

/** One finding as reviewWalk reads it. */
interface WalkedFinding {
  title: string;
  lines: string[];
  values: string[];
  citations: Citation[];
}

/**
 * The one walk of a review's findings: each column-0 `### ` line outside a fence in its first `## Findings` section
 * starts one, which holds its lines (fenced ones included), its `Repeats:` values and its `Where:` citations (both
 * read outside fences only).
 */
function reviewWalk(text: unknown): WalkedFinding[] {
  const found: WalkedFinding[] = [];
  for (const { line, inFence } of sectionLines(fenced(text), 'Findings') || []) {
    if (!inFence && line.startsWith('### ')) found.push({ title: line.slice(4).trim(), lines: [], values: [], citations: [] });
    const f = found.at(-1);
    if (!f) continue;
    f.lines.push(line);
    if (inFence) continue;
    const repeats = REPEATS_LINE.exec(line);
    if (repeats) f.values.push(markerValue(repeats[1] ?? ''));
    const where = WHERE_LINE.exec(line);
    if (where) for (const c of textCitations(where[1] ?? '')) f.citations.push(c);
  }
  return found;
}

/** One finding of a review: its number from 1 and what its `Repeats:` marker lines say. */
export interface ReviewFinding {
  n: number;
  repeats: boolean | null;
}

/** One finding of a review in full: its number, title, text and citations. */
export interface ReviewFindingDetail {
  n: number;
  title: string;
  text: string;
  citations: Citation[];
}

/**
 * The findings of a review file (reviewWalk), numbered from 1, with what each one's `Repeats:` marker lines say
 * (repeatsValue). Pure; never throws.
 */
export function reviewFindings(text: unknown): ReviewFinding[] {
  return reviewWalk(text).map((f, i) => ({ n: i + 1, repeats: repeatsValue(f.values) }));
}

/** Each finding of a review file (reviewWalk), with reviewFindings' `n`: `title` (the `### ` line's text, trimmed), `text` (its
 * lines, trailing blank ones dropped, joined with LF) and `citations` (from its `Where:` lines outside fences). Never throws. */
export function reviewFindingDetails(text: unknown): ReviewFindingDetail[] {
  try {
    if (typeof text !== 'string') return [];
    return reviewWalk(text).map((f, i) => {
      let end = f.lines.length;
      while (end > 0 && !f.lines[end - 1]?.trim()) end--;
      return { n: i + 1, title: f.title, text: f.lines.slice(0, end).join('\n'), citations: f.citations };
    });
  } catch {
    return [];
  }
}
