// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { matchesAny } from '../paths.mts';
import { dig, isPlain, stringList } from '../values.mts';
import { INVISIBLE, fenced, normalise } from '../markdown.mts';
import { codeSpans } from './code-spans.mts';

export const anchorList = (cfg: unknown): string[] => stringList(dig(cfg, 'probes', 'anchors'));
export const traceAnchorList = (cfg: unknown): string[] => stringList(dig(cfg, 'probes', 'traceAnchors'));
export const testAnchorList = (cfg: unknown): string[] => stringList(dig(cfg, 'probes', 'testAnchors'));
export const docAnchorList = (cfg: unknown): string[] => stringList(dig(cfg, 'probes', 'docAnchors'));
export const isIdent = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_$]/.test(c);

/** `[position, anchor]` for each anchor `text` names as a whole name: no identifier character runs into it. */
export function anchorHits(text: string, anchors: readonly string[], offset = 0): [number, string][] {
  const at = (a: string): number => {
    for (let i = text.indexOf(a); i >= 0; i = text.indexOf(a, i + 1)) {
      if (!(isIdent(a[0]) && isIdent(text[i - 1])) && !(isIdent(a.at(-1)) && isIdent(text[i + a.length]))) return i;
    }
    return -1;
  };
  return anchors.map((a): [number, string] => [at(a), a]).filter(([i]) => i >= 0).map(([i, a]): [number, string] => [i + offset, a]);
}

const addHits = (found: Set<string>, hits: [number, string][]): void => hits.sort((x, y) => x[0] - y[0]).forEach(([, a]) => found.add(a));

export function specAnchors(spec: unknown, anchors: readonly string[]): string[] {
  const found = new Set<string>();
  const lines = fenced(String(spec ?? '').replace(INVISIBLE, ''));
  // A lower-case word (`routing`) counts only as code, so prose about routing does not fire.
  const lower = anchors.filter((a) => /^[a-z]+$/.test(a));
  let exempt = false;
  for (const l of lines) {
    if (!l.inFence && /^#{1,2} /.test(l.line)) exempt = !lines.unclosed && /^## self-check\s*$/i.test(l.line);
    if (exempt) continue;
    const hits = anchorHits(l.line, l.inFence ? anchors : anchors.filter((a) => !lower.includes(a)));
    if (!l.inFence) for (const s of codeSpans(l.line)) hits.push(...anchorHits(s.body, lower, s.start));
    addHits(found, hits);
  }
  return [...found];
}

const DIFF_PATH = /^(?:diff --git a\/(.*) b\/(.*)|--- a\/(.*)|\+\+\+ b\/(.*)|rename (?:from|to) (.*))$/;

/** One file of a diff as diffAnchors reads it: the paths its header names, whether one is quoted, and its hunk lines. */
interface DiffPiece {
  paths: string[];
  quoted: boolean;
  hunk: string[] | null;
}

function diffAnchors(diff: unknown, anchors: readonly string[], text: readonly string[], testPaths: readonly string[]): string[] {
  // The head of a context line that declares a JavaScript function or constant, up to its `(`, `<`, `:` or `=`.
  const DECL = /^ \s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function(?:\s*\*\s*|\s+)[A-Za-z_$][\w$]*\s*[(<]|^ \s*(?:export\s+)?const\s+[A-Za-z_$][\w$]*\s*[:=]/;
  const found = new Set<string>();
  const files: DiffPiece[] = [];
  let file: DiffPiece | null = null;
  for (const line of normalise(diff).replace(INVISIBLE, '').split('\n')) {
    if (line.startsWith('diff --git ') || !file) files.push(file = { paths: [], quoted: false, hunk: null });
    if (!file.hunk && line.startsWith('@@')) file.hunk = [];
    if (file.hunk) file.hunk.push(line);
    else if (/^(?:diff --git|---|\+\+\+|rename from|rename to) .*"/.test(line)) file.quoted = true;
    else file.paths.push(...(line.match(DIFF_PATH)?.slice(1).filter((p): p is string => Boolean(p)) || []));
  }
  for (const f of files) {
    for (const p of f.paths) for (const a of anchors) { const n = a.replace(/^path:/, ''); if (n.includes('.') && (p === n || p.endsWith(`/${n}`))) found.add(a); }
    const prose = f.paths.length && !f.quoted && f.paths.every((p) => /\.md$/i.test(p) || matchesAny(p, testPaths));
    if (prose) continue;
    // A context line (leading space) is read only through its declaration head, so a rule name that merely
    // sits beside the change does not fire; changed lines, `@@` headers and any other line are read whole.
    const read = (line: string): string => (line.startsWith(' ') ? line.match(DECL)?.[0] || '' : line);
    for (const line of f.hunk || []) addHits(found, anchorHits(read(line), text));
  }
  return [...found];
}

/** The rule anchors a spec and a diff name, as ruleAnchors gives them. */
export interface RuleAnchors {
  spec: string[];
  diff: string[];
}

/** The rule anchors (cfg.probes.anchors) a spec and a diff name, each in first-seen order. */
export function ruleAnchors(input: unknown, cfg: unknown = DEFAULT_CONFIG): RuleAnchors {
  const anchors = anchorList(cfg);
  // A `path:<file>` anchor fires only on a changed path; every other anchor fires on text as well.
  const text = anchors.filter((a) => !a.startsWith('path:'));
  const spec = isPlain(input) ? input.spec : undefined;
  const diff = isPlain(input) ? input.diff : undefined;
  return { spec: specAnchors(spec, text), diff: diffAnchors(diff, anchors, text, stringList(dig(cfg, 'slop', 'testPaths'))) };
}
