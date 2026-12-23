// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { matchesAny } from '../paths.mts';
import { dig, isPlain, stringList } from '../values.mts';
import { INVISIBLE, fenced, normalise, sectionLines, tokens } from '../markdown.mts';
import { spanBodies } from './code-spans.mts';

// ---------------------------------------------------------------- Plan callers (#221)

// The declaration grammar planCallers reads is JavaScript's, so the extensions follow the grammar, not the project.
export const SOURCE_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx'];

/** The tracked paths spec-done reads for callers and for the context pack, in input order, each once: JavaScript and TypeScript sources outside test and generated paths. */
export function callerSourcePaths(files: unknown, cfg: unknown = DEFAULT_CONFIG): string[] {
  if (!Array.isArray(files)) return [];
  const skipped = [...stringList(dig(cfg, 'slop', 'testPaths')), ...stringList(dig(cfg, 'slop', 'generated'))];
  const kept = new Set<string>();
  for (const p of files) {
    if (typeof p === 'string' && SOURCE_EXTENSIONS.some((e) => p.endsWith(e)) && !matchesAny(p, skipped)) kept.add(p);
  }
  return [...kept];
}

// A maximal run of identifier characters; one that starts with a digit is not a name.
// A Plan file name run: identifier characters, `.` and `-`; anything else, `/` and `\` included, is a boundary.
export const FILE_RUN = /[\w$.-]+/g;
// A column-0 declaration head: optional export, default and async, then `function` and a name, or const, let or var, a name and `=`.
export const DECLARED = /^(?:export[ \t]+)?(?:default[ \t]+)?(?:async[ \t]+)?(?:function(?:[ \t]*\*[ \t]*|[ \t]+)([A-Za-z_$][\w$]*)|(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)[ \t]*=)/;
// What follows `=` in a function-valued constant: function, async, `(`, or a parameter name and `=>`.
const FUNCTION_VALUE = /^[ \t]*(?:function|async|\(|[A-Za-z_$][\w$]*[ \t]*=>)/;
// A line that keeps the open body going: empty, or starting with white space or a closing bracket.
export const BODY_GOES_ON = /^(?:$|[ \t})\]])/;
const PLAIN_NAME = /^[A-Za-z_$][\w$]*$/;

/** A FILE_RUN match without its trailing dots, so a file name ending a sentence is still that file name. */
export function trimDots(run: string): string {
  let end = run.length;
  while (end > 0 && run[end - 1] === '.') end--;
  return run.slice(0, end);
}

/** The first `## Plan` section's names, in first-seen order, and its file names, read as specAnchors reads a spec. */
function planNames(spec: string): { names: Set<string>; files: Set<string> } {
  const names = new Set<string>();
  const files = new Set<string>();
  for (const { line, inFence } of sectionLines(fenced(spec.replace(INVISIBLE, '')), 'Plan') || []) {
    const spanned = inFence ? null : new Set(spanBodies(line).flatMap((b) => tokens(b).map(([, t]) => t)));
    for (const [, t] of tokens(line)) if (inFence || !/^[a-z]+$/.test(t) || spanned?.has(t)) names.add(t);
    for (const [run] of line.matchAll(FILE_RUN)) {
      const file = trimDots(run);
      if (file) files.add(file);
    }
  }
  return { names, files };
}

/**
 * One source read for callers: the Plan names it declares as functions at top level, and for each anchor it declares
 * at top level, the Plan names that anchor's bodies use (not its own name, not a property read after a single `.`).
 */
function sourceUses(text: string, names: Set<string>, anchors: Set<string>): { declared: Set<string>; uses: Map<string, Set<string>> } {
  const declared = new Set<string>();
  const uses = new Map<string, Set<string>>();
  let open: { name: string; used: Set<string> } | null = null;
  for (const line of normalise(text).split(/[\r\n]/)) {
    const head = line.match(DECLARED);
    if (head) {
      // DECLARED always captures a name in one of its two groups.
      const name = head[1] ?? head[2] ?? '';
      if (names.has(name) && (head[1] || FUNCTION_VALUE.test(line.slice(head[0].length)))) declared.add(name);
      if (anchors.has(name)) {
        let used = uses.get(name);
        if (!used) uses.set(name, used = new Set());
        open = { name, used };
      } else open = null;
    } else if (!BODY_GOES_ON.test(line)) open = null;
    if (!open) continue;
    for (const [at, t] of tokens(line)) {
      if (t !== open.name && names.has(t) && !(line[at - 1] === '.' && line[at - 2] !== '.')) open.used.add(t);
    }
  }
  return { declared, uses };
}

/** One anchor planCallers finds: the Plan functions its body calls, and the source it is in. */
export interface PlanCaller {
  anchor: string;
  calls: string[];
  path: string;
}

/**
 * The anchors (plain names among `anchors`) whose top-level body, in a source whose file name the spec's first
 * `## Plan` names, uses a function that the Plan names and that same source declares at top level. One level only.
 * `input` is `{ spec, sources }`, sources `[{ path, text }]`. Returns `[{ anchor, calls, path }]` in `anchors` order;
 * `calls` in Plan order, `path` the first such source. Pure; never throws; linear in the length of spec and sources.
 */
export function planCallers(input: unknown, anchors: unknown): PlanCaller[] {
  const spec = isPlain(input) && typeof input.spec === 'string' ? input.spec : '';
  const sources: unknown[] = isPlain(input) && Array.isArray(input.sources) ? input.sources : [];
  const wanted = stringList(anchors).filter((a) => PLAIN_NAME.test(a));
  const plan = planNames(spec);
  if (!plan.names.size || !wanted.length) return [];
  const order = new Map([...plan.names].map((n, i) => [n, i]));
  const anchorSet = new Set(wanted);
  const found = new Map<string, PlanCaller>();
  for (const s of sources) {
    if (!isPlain(s) || typeof s.path !== 'string' || typeof s.text !== 'string') continue;
    const path = s.path;
    if (!plan.files.has(path.slice(path.lastIndexOf('/') + 1))) continue;
    const { declared, uses } = sourceUses(s.text, plan.names, anchorSet);
    for (const [anchor, used] of uses) {
      const calls = [...used].filter((n) => declared.has(n));
      if (calls.length && !found.has(anchor)) found.set(anchor, { anchor, calls: calls.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)), path });
    }
  }
  return [...new Set(wanted)].flatMap((a) => {
    const caller = found.get(a);
    return caller ? [caller] : [];
  });
}
