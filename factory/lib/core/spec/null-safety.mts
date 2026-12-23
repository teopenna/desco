// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { dig, lookup, stringList } from '../values.mts';
import { INVISIBLE, fenced, spanRanges } from '../markdown.mts';
import type { SpanRange } from '../markdown.mts';
import { isIdent } from './anchors.mts';
import { leadWith, probe } from './probe.mts';
import type { AnchorCheck, Probe } from './probe.mts';

// ---------------------------------------------------------------- Never throws (lesson L78)

const NULL_FORMAT = 'See "Never throws" in .claude/agents/factory-spec.md.';
const NULL_EXEMPT = /^## (?:out of scope|assumptions|self-check|i\/o trace|boundary probes)\s*$/i;
const CRITERIA_HEADING = /^## acceptance criteria\s*$/i;
const BARE_NAME = /^[A-Za-z_$][\w$]*$/;
// A span body in call form: optional export and async words, then `function name (` or a dotted `name(`.
const CALL_FORM = /^(?:(?:export|async)\s+)*(?:function\s+([A-Za-z_$][\w$]*)\s*\(|(?:[A-Za-z_$][\w$]*\.)*([A-Za-z_$][\w$]*)\()/;
const ARRAY_NULL = /\[\s*null\s*\]/g;
const PLAIN_NULL = /(?<![\w$])null(?![\w$])/g;
const FUNCTION_DECLARATION = /(?<![\w$])function\s+([A-Za-z_$][\w$]*)\s*\(/g;
const OPENER_OF: Readonly<Record<string, string>> = { ')': '(', '}': '{', ']': '[' };
const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);

/** The lower-case phrases of cfg.probes.throwClaims, each white-space run read as one space; empty ones dropped. */
export const throwClaimList = (cfg: unknown): string[] => stringList(dig(cfg, 'probes', 'throwClaims')).map((p) => p.trim().replace(/\s+/g, ' ').toLowerCase()).filter(Boolean);

/** Does `stretch` hold one of `phrases` at its start or after a character that cannot be part of a name? */
export function holdsClaim(stretch: string, phrases: readonly string[]): boolean {
  const text = stretch.replace(/\s+/g, ' ').toLowerCase();
  return phrases.some((p) => {
    for (let i = text.indexOf(p); i >= 0; i = text.indexOf(p, i + 1)) if (!isIdent(text[i - 1])) return true;
    return false;
  });
}

/** `line` with each code span spanRanges pairs replaced by spaces, so positions stay. */
const blankSpans = (line: string, spans: readonly SpanRange[]): string => {
  let out = '';
  let at = 0;
  for (const s of spans) { out += line.slice(at, s.at) + ' '.repeat(s.end - s.at); at = s.end; }
  return out + line.slice(at);
};

/** Where a `(` opens a parameter list: the name before it, whether `function` comes before that, and where the signature starts. */
interface ListOpener {
  name: string;
  fn: boolean;
  from: number;
}

/** The name a `(` at `i` of `code` opens a parameter list for, with where its signature text starts; null for a bracket. */
function listOpener(code: string, i: number): ListOpener | null {
  let end = i;
  while (isSpace(code[end - 1])) end--;
  let start = end;
  while (isIdent(code[start - 1])) start--;
  if (start === end) return null;
  let before = start;
  while (isSpace(code[before - 1])) before--;
  const fn = before < start && before >= 8 && code.slice(before - 8, before) === 'function' && !isIdent(code[before - 9]);
  if (end < i && !fn) return null;
  return { name: code.slice(start, end), fn, from: fn ? before - 8 : start };
}

/** An open parameter list in readSignatures, and what has been read of it so far. */
interface ParamList extends ListOpener {
  paramStart: boolean;
  closed?: boolean;
  patternDefault?: boolean;
  destructures?: boolean;
}

/** An open bracket in readSignatures: a parameter list, a destructuring pattern in one, or any other bracket. */
interface Frame {
  bracket: string;
  pattern?: boolean;
  list?: ParamList;
}

/**
 * Reads one piece of code (a span body or a fence line) for the names it writes in call form and for its signatures
 * that destructure a parameter, as positions: `found(name, from, to)` for each, in the order their lists close.
 * One left-to-right bracket stack; a closer that does not match the innermost opener is skipped.
 */
function readSignatures(code: string, calledAs: Set<string>, found: (name: string, from: number, to: number) => void): void {
  const stack: Frame[] = [];
  for (let i = 0; i < code.length; i++) {
    const c = code.charAt(i);
    const list = stack.at(-1)?.list ?? null;
    if (list && !isSpace(c)) {
      if (list.closed) {
        list.closed = false;
        if (c === '=' && code[i + 1] !== '=' && code[i + 1] !== '>') list.patternDefault = true;
      }
      if (list.paramStart) {
        list.paramStart = false;
        if (c === '{' || c === '[') { list.destructures = true; stack.push({ bracket: c, pattern: true }); continue; }
      }
      if (c === ',') { list.paramStart = true; continue; }
    }
    const opener = lookup(OPENER_OF, c);
    if (c === '(') {
      const head = listOpener(code, i);
      if (head) calledAs.add(head.name);
      stack.push(head ? { bracket: c, list: { ...head, paramStart: true } } : { bracket: c });
    } else if (c === '{' || c === '[') stack.push({ bracket: c });
    else if (opener && stack.at(-1)?.bracket === opener) {
      const frame = stack.pop();
      // A pattern is pushed straight onto its parameter list, so that list is on top again once the pattern closes.
      const top = stack.at(-1);
      if (frame?.pattern && top?.list) top.list.closed = true;
      const closing = frame?.list;
      if (closing && closing.destructures && (closing.fn || closing.patternDefault)) found(closing.name, closing.from, i + 1);
    }
  }
}

/** Each `name(` in `code` (a whole name) with whether a plain `null`, and whether a `[null]`, comes after it. */
function nullCalls(code: string, nulls: Set<string>, arrays: Set<string>): void {
  const ranges = [...code.matchAll(ARRAY_NULL)].map((m): [number, number] => [m.index, m.index + m[0].length]);
  let lastPlain = -1;
  let r = 0;
  for (const m of code.matchAll(PLAIN_NULL)) {
    let range = ranges[r];
    while (range && range[1] <= m.index) range = ranges[++r];
    if (!(range && range[0] <= m.index)) lastPlain = m.index;
  }
  const lastArray = ranges.at(-1)?.[0] ?? -1;
  // Whole runs of name characters, so a long run is matched once rather than from each of its positions. A run that
  // starts with a digit is no tied name, since tied names start as a name does.
  for (const m of code.matchAll(/[\w$]+/g)) {
    if (code[m.index + m[0].length] !== '(') continue;
    if (lastPlain > m.index) nulls.add(m[0]);
    if (lastArray > m.index) arrays.add(m[0]);
  }
}

/** A name a never-throws claim may be tied to: `bare` when a code span holds the name alone, not in call form. */
interface ClaimCandidate {
  name: string;
  bare: boolean;
}

/** What stops this spec at spec-done for lesson L78: nothing when no claim phrase (cfg.probes.throwClaims, empty by default) is tied to a function. Pure; never throws; takes its arguments whole. */
export function missingNullSafety(spec: unknown, cfg: unknown = DEFAULT_CONFIG): AnchorCheck {
  const phrases = throwClaimList(cfg);
  if (typeof spec !== 'string' || !phrases.length) return { anchors: [], problems: [] };
  const lines = fenced(spec.replace(INVISIBLE, ''));
  const candidates: ClaimCandidate[] = [];
  const calledAs = new Set<string>();
  const signatures = new Map<string, { piece: number; from: number; text: () => string }>();
  const nulls = new Set<string>();
  const arrays = new Set<string>();
  let comment = false;
  let exempt = false;
  let criteria = 'before';
  let block: { claim: boolean; names: ClaimCandidate[] } | null = null;
  let piece = 0;
  for (const l of lines) {
    const spans = l.inFence ? [] : spanRanges(l.line);
    if (!l.inFence) {
      let covered: boolean = comment;
      for (const m of blankSpans(l.line, spans).matchAll(/<!--|-->/g)) if (m[0] === '<!--') comment = covered = true; else comment = false;
      if (covered) continue;
      if (/^#{1,2} /.test(l.line)) {
        exempt = !lines.unclosed && NULL_EXEMPT.test(l.line);
        criteria = criteria === 'before' && CRITERIA_HEADING.test(l.line) ? 'in' : criteria === 'in' ? 'after' : criteria;
      }
    }
    if (block && (!l.inFence || l.opens)) { if (block.claim) candidates.push(...block.names); block = null; }
    if (exempt) continue;
    const codes = l.inFence ? [l.line] : spans.map((s) => s.body);
    for (const code of codes) {
      piece++;
      // The first signature in the spec: earlier pieces first, then the earlier start within a piece.
      readSignatures(code, calledAs, (name, from, to) => {
        const seen = signatures.get(name);
        if (!seen || (seen.piece === piece && from < seen.from)) signatures.set(name, { piece, from, text: () => code.slice(from, to) });
      });
      if (criteria === 'in') nullCalls(code, nulls, arrays);
    }
    if (l.inFence) {
      block ??= { claim: false, names: [] };
      block.claim ||= holdsClaim(l.line, phrases);
      // FUNCTION_DECLARATION always captures the name.
      for (const m of l.line.matchAll(FUNCTION_DECLARATION)) block.names.push({ name: m[1] ?? '', bare: false });
      continue;
    }
    const stretches: string[] = [];
    let at = 0;
    for (const s of spans) { stretches.push(l.line.slice(at, s.at)); at = s.end; }
    stretches.push(l.line.slice(at));
    if (!stretches.some((s) => holdsClaim(s, phrases))) continue;
    for (const s of spans) {
      const body = s.body.trim();
      const call = body.match(CALL_FORM);
      // CALL_FORM always captures the name in one of its two groups.
      if (call) candidates.push({ name: call[1] ?? call[2] ?? '', bare: false });
      else if (BARE_NAME.test(body)) candidates.push({ name: body, bare: true });
    }
  }
  if (block?.claim) candidates.push(...block.names);
  const anchors = [...new Set(candidates.filter((c) => !c.bare || calledAs.has(c.name)).map((c) => c.name))];
  const problems: Probe[] = [];
  const nullRules: [string, Set<string>, string][] = [['null-call-missing', nulls, 'null'], ['null-array-call-missing', arrays, '[null]']];
  for (const name of anchors) {
    const signature = signatures.get(name);
    if (signature) {
      problems.push(probe('destructured-signature', `The signature \`${signature.text()}\` destructures a parameter of ${name}: a default applies only to undefined, so \`${name}(null)\` throws a TypeError. Take the argument whole and read its fields only when it is a plain object. ${NULL_FORMAT}`));
    }
    for (const [rule, set, arg] of nullRules) {
      if (!set.has(name)) problems.push(probe(rule, `No code span or code block line of the acceptance criteria holds \`${name}(\` with ${arg} after it. Add \`${name}(${arg})\`, or ${arg} inside the argument it takes whole, to a criterion with the result it gives. ${NULL_FORMAT}`));
    }
  }
  leadWith(problems, `Lesson L78: the spec says each of ${anchors.join(', ')} never throws.`);
  return { anchors, problems };
}
