// Part of factory/lib/core.mts: the text area (#578), whose public names text/index.mts lists.
// The relative link targets of a Markdown document.
// Callers import from core.mts, not from here.
import { codeSpans } from '../spec/index.mts';
import { fenced } from '../markdown.mts';

const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/;
const REFERENCE_DEFINITION = /^ {0,3}\[([^\]]+)\]:/;
const URI_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/** CommonMark's backslash escapes: a backslash before ASCII punctuation is dropped; any other backslash stays. */
const unescapeTarget = (s: string): string => s.replace(/\\(.)/g, (pair: string, c: string) => (ASCII_PUNCTUATION.test(c) ? c : pair));

/** The inline link target at `j`, after `](`, as [target, position after it], or null; escapes are read as CommonMark's. */
function readInlineTarget(line: string, j: number): [string, number] | null {
  let target = '';
  let i = j;
  if (line[i] === '<') {
    for (i++; i < line.length && line[i] !== '>'; i++) {
      if (line[i] === '\\' && ASCII_PUNCTUATION.test(line[i + 1] ?? '')) target += line.charAt(++i);
      else target += line.charAt(i);
    }
    return i < line.length ? [target, i + 1] : null;
  }
  let depth = 0;
  for (; i < line.length && !/\s/.test(line.charAt(i)); i++) {
    const c = line.charAt(i);
    if (c === '\\' && ASCII_PUNCTUATION.test(line[i + 1] ?? '')) { target += line.charAt(++i); continue; }
    if (c === '(') depth++;
    else if (c === ')' && depth-- === 0) break;
    target += c;
  }
  return [target, i];
}

/** A link target as a repository path: no fragment or query, percent-decoded; null for URLs and anchors. */
function localTarget(target: string): string | null {
  const path = target.split(/[#?]/, 1)[0];
  if (!path || path.startsWith('//') || URI_SCHEME.test(path)) return null;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** A line's reference definition target, unescaped, or null when the line is not one. Footnotes (`[^1]:`) are not. */
function referenceTarget(line: string): string | null {
  const m = line.match(REFERENCE_DEFINITION);
  if (!m || (m[1] ?? '').startsWith('^')) return null;
  const rest = line.slice(m[0].length).replace(/^[ \t]*/, '');
  // The pattern matches every string, so `?? ''` never applies.
  const token = rest.match(/^\S*/)?.[0] ?? '';
  const after = rest.slice(token.length).replace(/^[ \t]*/, '');
  if (!token || (after && !`"'(`.includes(after.charAt(0)))) return null;
  return unescapeTarget(token.startsWith('<') && token.endsWith('>') ? token.slice(1, -1) : token);
}

/** One relative link target relativeLinks finds: the line it is on, counted from 1, and the path. */
export interface RelativeLink {
  line: number;
  target: string;
}

/**
 * The relative link targets of a Markdown text's inline links, images and reference definitions outside code, as `{ line, target }`
 * in text order. URLs and `#anchor` targets are left out; a fragment or query is dropped and the rest percent-decoded.
 */
export function relativeLinks(text: unknown): RelativeLink[] {
  if (typeof text !== 'string') return [];
  const links: RelativeLink[] = [];
  for (const [i, { line: raw, inFence }] of fenced(text, true).entries()) {
    if (inFence) continue;
    let line = raw;
    for (const s of codeSpans(raw)) line = line.slice(0, s.start) + ' '.repeat(s.end - s.start) + line.slice(s.end);
    const add = (target: string): void => {
      const path = localTarget(target);
      if (path !== null) links.push({ line: i + 1, target: path });
    };
    const reference = referenceTarget(line);
    if (reference !== null) { add(reference); continue; }
    // Once a <target> finds no closing > before the line ends, none after it can, so it is not read again (linear time).
    let noAngleClose = line.length;
    for (let from = line.indexOf(']('); from >= 0; from = line.indexOf('](', from)) {
      let j = from + 2;
      while (line[j] === ' ' || line[j] === '\t') j++;
      const read = line[j] === '<' && j > noAngleClose ? null : readInlineTarget(line, j);
      if (!read) { noAngleClose = Math.min(noAngleClose, j); from += 2; continue; }
      const [target, end] = read;
      let k = end;
      while (line[k] === ' ' || line[k] === '\t') k++;
      if (k < line.length && `)"'(`.includes(line.charAt(k))) add(target);
      from = Math.max(end, from + 2);
    }
  }
  return links;
}
