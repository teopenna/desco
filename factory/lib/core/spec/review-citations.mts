// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { SHA } from '../base.mts';
import { isPlain } from '../values.mts';
import { CITATION_LIMITS, documentCitations } from '../citations.mts';
import type { DocumentCitation } from '../citations.mts';

// A cited path as written, then without a leading a/ or b/ diff prefix.
const pathCandidates = (path: string): string[] => (path.startsWith('a/') || path.startsWith('b/') ? [path, path.slice(2)] : [path]);
const stringSet = (value: unknown): Set<string> | null => (Array.isArray(value) ? new Set(value.filter((s): s is string => typeof s === 'string')) : null);

/** How decideReworkScope judges a rework: 'untouched' is the only sloppy one. */
export type ReworkRule = 'first-review' | 'none-failed' | 'unreadable' | 'unchanged' | 'not-ancestor' | 'touched' | 'no-citations' | 'untouched';

/** One failed reviewer's own mark in decideReworkScope. */
export type ReworkMark = 'unreadable' | 'touched' | 'untouched' | 'no-citations';

/** What decideReworkScope gives. */
export interface ReworkScope {
  rule: ReworkRule;
  failed: string[];
  cited: number;
  byReviewer: Record<string, ReworkMark>;
}

/**
 * Did the rework since the last failed review touch any file that review's failed findings cited? `input` is
 * { previous (job.verdicts[R - 1]), head (the gated commit), texts ({ <reviewer>: review file text }), files (the tree
 * at the failed commit), changed (the paths the branch's own first-parent, non-merge commits changed since then, both
 * rename sides), ancestor (whether the failed commit is an ancestor of head) }. Returns { rule, failed, cited, byReviewer }:
 * rule is 'first-review', 'none-failed', 'unreadable', 'unchanged', 'not-ancestor', 'touched', 'no-citations' or
 * 'untouched' (the only sloppy one); failed the reviewers whose verdict was 'fail', in verdict order; cited the distinct
 * cited paths kept (those the tree or `changed` holds); byReviewer each failed reviewer's own mark. Pure; never throws.
 */
export function decideReworkScope(input: unknown): ReworkScope {
  const quiet = (rule: ReworkRule, failed: string[] = []): ReworkScope => ({ rule, failed, cited: 0, byReviewer: {} });
  try {
    if (!isPlain(input)) return quiet('first-review');
    const previous = input.previous;
    if (!isPlain(previous)) return quiet('first-review');
    const { head, files, changed, ancestor } = input;
    const verdict = (name: string): Record<string, unknown> | null => {
      const v = previous[name];
      return isPlain(v) ? v : null;
    };
    const failed = Object.keys(previous).filter((name) => verdict(name)?.verdict === 'fail');
    if (!failed.length) return quiet('none-failed');
    // failed is not empty, and each of its names holds a plain verdict.
    const commit = verdict(failed[0] ?? '')?.commit;
    const readable = typeof commit === 'string' && SHA.test(commit) && failed.every((name) => verdict(name)?.commit === commit)
      && typeof head === 'string' && SHA.test(head) && Array.isArray(files) && Array.isArray(changed) && typeof ancestor === 'boolean';
    if (!readable) return quiet('unreadable', failed);
    if (commit === head) return quiet('unchanged', failed);
    if (!ancestor) return quiet('not-ancestor', failed);
    // Both are arrays here, so neither set is null.
    const tree = stringSet(files) ?? new Set<string>();
    const touched = stringSet(changed) ?? new Set<string>();
    const texts = isPlain(input.texts) ? input.texts : {};
    const kept = new Set<string>();
    const mark = (name: string): ReworkMark => {
      const text = Object.hasOwn(texts, name) ? texts[name] : undefined;
      if (typeof text !== 'string') return 'unreadable';
      const own: string[] = [];
      for (const c of documentCitations({ document: 'review', text })) {
        const path = pathCandidates(c.path).find((p) => tree.has(p) || touched.has(p));
        if (path !== undefined) own.push(path);
      }
      for (const path of own) kept.add(path);
      if (own.some((p) => touched.has(p))) return 'touched';
      return own.length ? 'untouched' : 'no-citations';
    };
    const marks = failed.map((name): [string, ReworkMark] => [name, mark(name)]);
    const all = marks.map(([, m]) => m);
    const rule = all.includes('touched') ? 'touched'
      : all.includes('unreadable') ? 'unreadable'
        : all.every((m) => m === 'no-citations') ? 'no-citations' : 'untouched';
    return { rule, failed, cited: kept.size, byReviewer: Object.fromEntries(marks) };
  } catch {
    return quiet('unreadable');
  }
}

/** A text's line count: 0 when empty, else its LF count plus one, less one when it ends in LF. */
function lineCount(text: string): number {
  if (text === '') return 0;
  let count = 1;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) count++;
  return text.endsWith('\n') ? count - 1 : count;
}

/**
 * The files whose text at the gated commit judges a document's citations (`files`, the commit's tree): for a review,
 * each cited path with a line, as the tree holds it; for a build note, each file a test name is quoted after. Distinct,
 * in first-citation order, at most CITATION_LIMITS.blobs. Never throws; [] on odd arguments or when `files` is not an array.
 */
export function citationBlobPaths(arg: unknown): string[] {
  try {
    if (!isPlain(arg)) return [];
    const files = stringSet(arg.files);
    if (!files) return [];
    const review = arg.document === 'review';
    const paths = new Set<string>();
    for (const c of documentCitations(arg)) {
      if (paths.size === CITATION_LIMITS.blobs) break;
      const path = review
        ? c.claim === 'path' && c.from !== undefined && pathCandidates(c.path).find((p) => files.has(p))
        : c.claim === 'test' && files.has(c.path) && c.path;
      if (path) paths.add(path);
    }
    return [...paths];
  } catch {
    return [];
  }
}

/** Why the facts contradict a citation. */
export type CitationRule = 'path-missing' | 'line-out-of-range' | 'change-not-in-diff' | 'test-not-in-file';

/** One citation the facts contradict: its 1-based line and the rule. */
export interface ContradictedCitation {
  line: number;
  rule: CitationRule;
}

/** A file's text in `blobs`, with what has been worked out from it so far. */
interface CitedBlob {
  text: string;
  names: Map<string, boolean>;
  count?: number;
  bare?: string;
}

/**
 * The citations of documentCitations that the facts contradict, as [{ line, rule }] in its order, repeats kept.
 * A review: `files` (the gated commit's tree; when not an array nothing is judged) and `changed` (the branch diff's
 * paths, both rename sides) give 'path-missing' for a path neither holds, and a cited line or range not inside the
 * file's text in `blobs` gives 'line-out-of-range'. A build note: a `## What changed` path the `changed` array lacks
 * gives 'change-not-in-diff', and a quoted name the file's text in `blobs` lacks, as written or with backslashes
 * removed, 'test-not-in-file'. A path whose text `blobs` lacks is not judged. Pure; never throws.
 */
export function contradictedCitations(arg: unknown): ContradictedCitation[] {
  try {
    const citations = documentCitations(arg);
    // documentCitations gives none for anything but a plain object.
    if (!citations.length || !isPlain(arg)) return [];
    const review = arg.document === 'review';
    const files = review ? stringSet(arg.files) : null;
    if (review && !files) return [];
    const changed = stringSet(arg.changed) ?? (review ? new Set<string>() : null);
    const blobs = isPlain(arg.blobs) ? arg.blobs : null;
    const known = new Map<string, CitedBlob | null>();
    const blob = (path: string): CitedBlob | null => {
      let b = known.get(path);
      if (b === undefined) {
        const text = blobs && Object.hasOwn(blobs, path) ? blobs[path] : undefined;
        known.set(path, b = typeof text === 'string' ? { text, names: new Map() } : null);
      }
      return b;
    };
    const pathRule = (c: DocumentCitation, paths: string[], tree: Set<string>, diff: Set<string>): CitationRule | null => {
      const held = paths.find((p) => tree.has(p));
      if (held === undefined) return paths.some((p) => diff.has(p)) ? null : 'path-missing';
      // Only a path citation carries a line; citationPath gives `to` whenever it gives `from`.
      if (c.claim !== 'path' || c.from === undefined) return null;
      const b = blob(held);
      if (!b) return null;
      b.count ??= lineCount(b.text);
      const to = c.to ?? c.from;
      return c.from < 1 || c.from > to || to > b.count ? 'line-out-of-range' : null;
    };
    const testRule = (c: Extract<DocumentCitation, { claim: 'test' }>): CitationRule | null => {
      const b = blob(c.path);
      if (!b) return null;
      if (!b.names.has(c.test)) {
        b.bare ??= b.text.replaceAll('\\', '');
        b.names.set(c.test, b.text.includes(c.test) || b.bare.includes(c.test));
      }
      return b.names.get(c.test) ? null : 'test-not-in-file';
    };
    const rule = (c: DocumentCitation): CitationRule | null => {
      const paths = pathCandidates(c.path);
      // A review always has both sets here.
      if (review && files) return pathRule(c, paths, files, changed ?? new Set());
      if (c.claim === 'test') return testRule(c);
      return changed && !paths.some((p) => changed.has(p)) ? 'change-not-in-diff' : null;
    };
    return citations.flatMap((c) => {
      const r = rule(c);
      return r ? [{ line: c.line, rule: r }] : [];
    });
  } catch {
    return [];
  }
}
