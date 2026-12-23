// Part of factory/lib/core.mts: the evals area (#576), whose public names evals/index.mts lists. Scoring one agent output against an eval case: the text normal form, the term and citation matcher.
// Callers import from core.mts, not from here.
import { checkReview, headingVerdict, reviewFindingDetails } from '../grill/index.mts';
import { isPlain, lookup } from '../values.mts';
import { fenced } from '../markdown.mts';
import { textCitations } from '../citations.mts';
import { GRILL_TITLE, grillFormatProblems, parseGrill } from '../grill-file.mts';
import type { Citation } from '../citations.mts';
import type { GrillSection } from '../grill-file.mts';
import type { EvalKind, EvalStage, EvalVerdictWord } from './case-format.mts';

/** What scoreEvalAttempt makes of one agent output against an eval case. */
export interface EvalScore {
  status: 'scored' | 'unreadable' | 'invalid-case';
  verdict: { expected: EvalVerdictWord | null; got: string | null; right: boolean };
  caught: string[];
  missed: string[];
  findings: number;
  unmatched: number;
  falseAlarms: number;
  formatProblems: number;
}

// The verdict each kind of case expects; a planted grill case is right with revise or ask.
const EVAL_VERDICTS: Readonly<Record<EvalStage, Readonly<Record<EvalKind, EvalVerdictWord>>>> = { grill: { planted: 'revise-or-ask', clean: 'clear' }, review: { planted: 'fail', clean: 'pass' } };
const EVAL_WORD = /[\p{L}\p{N}]/u;
const EVAL_TERM_EDGE = /[\p{L}\p{N}_]/u;

/** A text's normal form for matching: NFKC, lower case, backticks and `*` deleted, outer `_` made spaces, white space collapsed. */
export function evalText(s: unknown): string {
  const cps = [...String(s).normalize('NFKC').toLowerCase().replace(/[`*]/g, '')];
  const word = (c: string | undefined): boolean => c !== undefined && EVAL_WORD.test(c);
  return cps.map((c, i) => (c === '_' && !(word(cps[i - 1]) && word(cps[i + 1])) ? ' ' : c)).join('').replace(/\s+/g, ' ').trim();
}

/** The code point at `i`, or '' at or past the end. */
const pointAt = (s: string, i: number): string => { const cp = s.codePointAt(i); return cp === undefined ? '' : String.fromCodePoint(cp); };

/** The code point that ends just before `i`, or ''. */
const pointBefore = (s: string, i: number): string => (i === 0 ? '' : pointAt(s, i >= 2 && /[\udc00-\udfff]/.test(s.charAt(i - 1)) ? i - 2 : i - 1));

/** Does the normalised `term` occur in the normalised `text` with neither a letter, a digit nor `_` on either side? */
function termAt(text: string, term: string): boolean {
  if (!term) return false;
  for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + 1)) {
    const after = pointAt(text, i + term.length);
    if (!EVAL_TERM_EDGE.test(pointBefore(text, i)) && !EVAL_TERM_EDGE.test(after)) return true;
  }
  return false;
}

/** Does a citation meet a `where` entry: the same path, and overlapping lines when the entry has lines? */
function citationMeets(c: Citation, w: Record<string, unknown>): boolean {
  if (c.path !== w.path) return false;
  if (w.from === undefined && w.to === undefined) return true;
  // A checked case holds whole numbers here; Number() reads anything else as `<=` and `>=` would.
  return c.from !== undefined && c.to !== undefined && c.from <= c.to && c.from <= Number(w.to) && c.to >= Number(w.from);
}

/** One finding of an output as the matcher reads it: its grill section (none on a review), normal-form text and citations. */
interface EvalFinding {
  section?: GrillSection;
  text: string;
  citations: Citation[];
}

/** An expected finding with a string key: the entries scoreEvalAttempt scores. */
type KeyedEntry = Record<string, unknown> & { key: string };
const isKeyed = (e: unknown): e is KeyedEntry => isPlain(e) && typeof e.key === 'string';

/** The test that one expected finding is caught by a finding `{ section, text, citations }`, or null when it is malformed. */
function evalMatcher(e: KeyedEntry, stage: string): ((f: EvalFinding) => boolean) | null {
  const { terms, where, section } = e;
  const group = (g: unknown): g is string[] => Array.isArray(g) && g.length > 0 && g.every((t) => typeof t === 'string');
  if (!Array.isArray(terms) || !terms.length || !terms.every(group)) return null;
  if (where !== undefined && !(Array.isArray(where) && where.every(isPlain))) return null;
  const groups = terms.map((g) => g.map(evalText));
  return (f) => (stage !== 'grill' || section === undefined || section === 'any' || section === f.section)
    && groups.every((g) => g.some((t) => termAt(f.text, t)))
    && (where === undefined || where.some((w) => f.citations.some((c) => citationMeets(c, w))));
}

/** One output's findings as scoreEvalAttempt matches them, with its verdict word and format problem count. */
function evalOutput(stage: string, text: string): { got: string | null; findings: EvalFinding[]; problems: number } {
  if (stage === 'review') {
    const got = headingVerdict(fenced(text));
    const findings = reviewFindingDetails(text).map((f) => ({ text: evalText(f.text), citations: f.citations }));
    return { got, findings, problems: got ? checkReview(text, got).length : 0 };
  }
  const title = fenced(text, true).find((l) => !l.inFence && l.line.startsWith('# '))?.line;
  const grill = parseGrill(text);
  return {
    got: title && GRILL_TITLE.test(title) ? title.slice(title.lastIndexOf(' ') + 1).toLowerCase() : null,
    findings: grill.items.map((it) => ({ section: it.section, text: evalText(it.quote), citations: textCitations(it.quote) })),
    problems: grillFormatProblems(grill).length,
  };
}

/** Scores one agent output against an eval case. An expected finding is caught when one finding holds a term of every
 * group as a whole word (evalText, termAt) and meets one of its `where` entries. Status is `scored`, `unreadable` (no
 * output or no verdict) or `invalid-case`. Never throws. */
export function scoreEvalAttempt(evalCase: unknown, output: unknown): EvalScore {
  const zero = { findings: 0, unmatched: 0, falseAlarms: 0, formatProblems: 0 };
  const invalid: EvalScore = { status: 'invalid-case', verdict: { expected: null, got: null, right: false }, caught: [], missed: [], ...zero };
  try {
    if (!isPlain(evalCase)) return invalid;
    const { stage, kind, expected } = evalCase;
    if (!Array.isArray(expected)) return invalid;
    const wanted = lookup(lookup(EVAL_VERDICTS, stage) ?? {}, kind);
    if (wanted === undefined) return invalid;
    const entries = expected.filter(isKeyed);
    const unreadable: EvalScore = { status: 'unreadable', verdict: { expected: wanted, got: null, right: false }, caught: [], missed: entries.map((e) => e.key), ...zero };
    if (typeof output !== 'string') return unreadable;
    const { got, findings, problems } = evalOutput(String(stage), output);
    if (!got) return unreadable;
    const used = findings.map(() => false);
    const caught: string[] = [];
    const missed: string[] = [];
    for (const e of entries) {
      const caughtBy = evalMatcher(e, String(stage));
      let hit = false;
      findings.forEach((f, i) => { if (caughtBy?.(f)) hit = used[i] = true; });
      (hit ? caught : missed).push(e.key);
    }
    const right = wanted === 'revise-or-ask' ? got === 'revise' || got === 'ask' : got === wanted;
    return {
      status: 'scored', verdict: { expected: wanted, got, right }, caught, missed, findings: findings.length,
      unmatched: kind === 'planted' ? used.filter((u) => !u).length : 0, falseAlarms: kind === 'clean' ? findings.length : 0, formatProblems: problems,
    };
  } catch {
    return invalid;
  }
}
