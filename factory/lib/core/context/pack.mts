// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { scanSecrets } from '../secrets.mts';
import { BODY_GOES_ON, ioTraceSteps, spanBodies } from '../spec/index.mts';
import type { IoTraceStep } from '../spec/index.mts';
import { at, isPlain } from '../values.mts';
import { INVISIBLE, TOKEN_RUN, citedPath, fenced, normalise } from '../markdown.mts';
import { commentedLines } from '../tables.mts';
import type { CommentableLine } from '../tables.mts';
import { byteCap } from './byte-cap.mts';
import { IDENT, MEMBER, afterSingleDot, bodyEnd, headOf, lineAt, memberLabel } from './source-heads.mts';
import type { Candidate, CodeNameKind } from './source-heads.mts';

/** A line of a file: its path and its 1-based line number. */
export interface Where {
  path: string;
  line: number;
}

// ---------------------------------------------------------------- context pack (#282)

const CONTEXT_PACK_BYTES = 40000;
// A span or copied line longer than this many code units is skipped (span) or cut (line).
const SPAN_MAX = 200;
export const LINE_MAX = 200;
const RESERVED = new Set(['null', 'true', 'false', 'undefined', 'this', 'return', 'function', 'const', 'let', 'var', 'class', 'new',
  'typeof', 'await', 'async', 'export', 'import', 'default', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break',
  'continue', 'throw', 'try', 'catch', 'finally', 'in', 'of', 'instanceof', 'void', 'delete', 'yield', 'NaN', 'Infinity']);
// A path citedPath keeps that is still absolute or a URL: a letter, scheme characters and `:` (`C:/`, `HTTPS://`).
const SCHEME_LIKE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
// A line of the doc comment above a head: `//`, `/*` or `*` after leading white space.
const DOC_LINE = /^\s*(?:\/\/|\/\*|\*)/;
const PACK_BUILT = "Built by `job.mjs spec-done` from spec.md and the job's worktree when the spec was accepted. This is not the repository's CONTEXT.md charter. It holds only what the spec names in inline code: look in the worktree for anything else, and for everything under Not found and Left out.";
const PACK_NOT_FOUND = 'Named in the spec, but neither declared at column 0 with `function`, `class`, `const`, `let` or `var` (or assigned as `a.b =`) in a JavaScript or TypeScript source, nor a tracked file (it may be a type, a config key, a property, a local name or a typo):';
const PACK_LEFT_OUT = 'Left out by the size cap: see Left out.';

/** One thing a spec names in inline code, as specCodeNames gives it: `line` is the 1-based spec line of its first sighting. */
export interface SpecCodeName {
  name: string;
  kind: CodeNameKind;
  line: number;
}

/** A head's place in the sources: its path and 0-based line index. */
interface Definition {
  path: string;
  index: number;
}

/** A line using a name: its path, 0-based line index and the head whose body it is in (null: top level). */
interface Use extends Definition {
  open: string | null;
}

interface SourceLines {
  path: string;
  lines: string[];
}

/** A pack line: its text, where a secret on it came from (null: the pack's own line), and the uncut line it was cut from. */
interface PackLine {
  text: string;
  origin: Where | null;
  uncut: string | null;
}

/** One entry of a pack section: its Left out label, where it came from, its lines and whether the cap kept it. */
interface PackEntry {
  label: string;
  origin: Where;
  lines: PackLine[];
  kept?: boolean;
}

interface PackSection {
  title: string;
  entries: PackEntry[];
  empty?: string;
  joined?: boolean;
}

/** A likely secret in a context pack: its rule and the origin of the line it fell on. */
export interface PackSecret {
  rule: string;
  path: string;
  line: number;
}

/** What contextPack gives: the text, or null and why. */
export interface ContextPack {
  text: string | null;
  reason: 'off' | 'secret' | 'error' | null;
  secrets: PackSecret[];
  dropped: string[];
  limit: number | null;
}

const candidateKey = (c: Candidate): string => `${c.kind}\0${c.name}`;
const cutLine = (line: string): string => (line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)} ...` : line);

/** What one inline code span body names: `{ kind, name }` (kind path, member or name), or null. */
function spanCandidate(raw: string): Candidate | null {
  const body = raw.trim();
  if (!body || body.length > SPAN_MAX) return null;
  const path = citedPath(body);
  if (path !== null && !path.startsWith('/') && !SCHEME_LIKE.test(path)) return { kind: 'path', name: path };
  if (body.includes('/')) return null;
  const member = body.match(MEMBER);
  if (member && !RESERVED.has(member[1] ?? '')) return { kind: 'member', name: memberLabel(member) };
  const id = body.match(IDENT);
  return id && !RESERVED.has(id[0]) ? { kind: 'name', name: id[0] } : null;
}

const lineCandidates = (line: string): Candidate[] => spanBodies(line).map(spanCandidate).filter((c) => c !== null);

/**
 * The names and paths a spec puts in inline code outside fences and HTML comments: `[{ name, kind, line }]`, each kind
 * and name once, in first-seen order, `line` the 1-based spec line of the first sighting. `[]` for anything but a string.
 */
export function specCodeNames(spec: unknown): SpecCodeName[] {
  if (typeof spec !== 'string') return [];
  const found = new Map<string, SpecCodeName>();
  const lines: CommentableLine[] = commentedLines(fenced(spec.replace(INVISIBLE, ''), true));
  lines.forEach((l, i) => {
    if (l.inFence || l.commented) return;
    for (const c of lineCandidates(l.line)) if (!found.has(candidateKey(c))) found.set(candidateKey(c), { name: c.name, kind: c.kind, line: i + 1 });
  });
  return [...found.values()];
}


/**
 * One pass over the sources (path order): every head by candidate key, and for each of `names`, the lines using it as a
 * whole token, not after a single `.` and not the head that declares it, each with the head whose body it is in.
 */
function indexSources(sources: readonly SourceLines[], names: readonly string[]): { heads: Map<string, Definition[]>; uses: Map<string, Use[]> } {
  const heads = new Map<string, Definition[]>();
  const uses = new Map<string, Use[]>(names.map((n) => [n, []]));
  for (const { path, lines } of sources) {
    let open: string | null = null;
    lines.forEach((line, index) => {
      const head = headOf(line);
      if (head) {
        open = head.name;
        const key = candidateKey(head);
        let list = heads.get(key);
        if (!list) heads.set(key, list = []);
        list.push({ path, index });
      } else if (!BODY_GOES_ON.test(line)) open = null;
      for (const m of line.matchAll(TOKEN_RUN)) {
        const list = uses.get(m[0]);
        if (!list || afterSingleDot(line, m.index)) continue;
        if (head?.kind === 'name' && head.name === m[0]) continue;
        const last = list.at(-1);
        if (last?.path !== path || last.index !== index) list.push({ path, index, open });
      }
    });
  }
  return { heads, uses };
}


// A pack line: its text, where a secret on it came from (null: the pack's own line), and the uncut line it was cut from.
const packLine = (text: string, origin: Where | null = null, uncut: string | null = null): PackLine => ({ text, origin, uncut });
const copied = (line: string, origin: Where): PackLine => packLine(cutLine(line), origin, line.length > LINE_MAX ? line : null);

function definitionEntry(c: Candidate, def: Definition, lines: readonly string[], more: number): PackEntry {
  const head = at(def.path, def.index);
  let top = def.index;
  while (top > 0 && def.index - top < 10 && DOC_LINE.test(lineAt(lines, top - 1))) top--;
  const end = bodyEnd(lines, def.index);
  const shownEnd = Math.min(end, def.index + 30);
  const shown: PackLine[] = [];
  for (let k = top; k < shownEnd; k++) shown.push(copied(lineAt(lines, k), at(def.path, k)));
  if (end > shownEnd) shown.push(packLine(`... ${end - shownEnd} more lines`, head));
  let longest = 2;
  for (const l of shown) for (const [run] of l.text.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  const fence = '`'.repeat(longest + 1);
  const out = [packLine(`### \`${c.name}\` (${def.path}:${head.line})`, head), packLine(''), packLine(fence), ...shown, packLine(fence)];
  if (more) out.push(packLine(''), packLine(`\`${c.name}\` has ${more} more definition${more === 1 ? '' : 's'}, not shown.`, head));
  return { label: `Definition of \`${c.name}\` (${def.path}:${head.line})`, origin: head, lines: out };
}

/** The Callers entry of a name whose first definition is `def`. */
function callersEntry(c: Candidate, def: Definition, uses: readonly Use[], sourceLines: ReadonlyMap<string, readonly string[]>): PackEntry {
  const first = at(def.path, def.index);
  const out = [packLine(`### Callers of \`${c.name}\``, first), packLine('')];
  for (const u of uses.slice(0, 5)) {
    const where = u.open === null ? 'at top level' : `in \`${u.open}\``;
    const prefix = `- ${u.path}:${u.index + 1} ${where}: `;
    const raw = lineAt(sourceLines.get(u.path) ?? [], u.index);
    const text = raw.trim();
    out.push(packLine(prefix + cutLine(text), at(u.path, u.index), text.length > LINE_MAX ? raw : null));
  }
  if (uses.length > 5) out.push(packLine(`- and ${uses.length - 5} more`, first));
  if (!uses.length) out.push(packLine('None found.'));
  return { label: `Callers of \`${c.name}\``, origin: first, lines: out };
}

function traceEntry(step: IoTraceStep, specLines: readonly string[], locate: (c: Candidate) => string): PackEntry {
  const origin = { path: 'spec.md', line: step.line + 1 };
  const out = [packLine(`### Step ${step.number} (spec.md:${origin.line})`, origin), packLine('')];
  const text = lineAt(step.lines, 0).replace(/^ {0,3}\d+[.)]/, '').trim();
  out.push(packLine(cutLine(text), origin, text.length > LINE_MAX ? lineAt(specLines, step.line) : null));
  const seen = new Map<string, Candidate>();
  for (const line of step.lines) for (const c of lineCandidates(line)) if (!seen.has(candidateKey(c))) seen.set(candidateKey(c), c);
  if (seen.size) out.push(packLine(''));
  for (const c of seen.values()) out.push(packLine(`- \`${c.name}\`: ${locate(c)}`, origin));
  return { label: `Trace step ${step.number} (spec.md:${origin.line})`, origin, lines: out };
}


/** The secrets in the pack's lines, by the origin of the line each fell on: `[{ rule, path, line }]`, once per rule, path and line. */
function packSecrets(lines: readonly PackLine[], text: string): PackSecret[] {
  const own = new Map(scanSecrets(text).map((h) => [(h.line ?? 0) - 1, h.rule]));
  const hits: PackSecret[] = [];
  const seen = new Set<string>();
  lines.forEach((l, i) => {
    const { path, line } = l.origin || { path: 'context.md', line: i + 1 };
    const mine = own.get(i);
    const rules = [...(mine === undefined ? [] : [mine]), ...(l.uncut === null ? [] : scanSecrets(l.uncut).map((h) => h.rule))];
    for (const rule of rules) {
      const key = `${rule}\0${path}\0${line}`;
      if (!seen.has(key)) { seen.add(key); hits.push({ rule, path, line }); }
    }
  });
  return hits;
}

/**
 * The context pack spec-done writes as context.md: from `input` `{ spec, files, sources }` (sources `[{ path, text }]`),
 * the spec's I/O trace steps, the definitions and callers of the names it puts in inline code, the tracked files it
 * names, what matched nothing, and what the cfg.contextPack.maxBytes cap left out. Returns
 * `{ text, reason, secrets, dropped, limit }`: text null with reason 'off' (a cap of 0), 'secret' (scanSecrets found
 * something; secrets names rule and origin, never the text) or 'error'. Pure; never throws; the same input gives the same text.
 */
export function contextPack(input: unknown, cfg: unknown = DEFAULT_CONFIG): ContextPack {
  try {
    const cap = byteCap(cfg, 'contextPack', CONTEXT_PACK_BYTES);
    const { limit } = cap;
    if (limit === 0) return { text: null, reason: 'off', secrets: [], dropped: [], limit };
    const fields = isPlain(input) ? input : {};
    const spec = typeof fields.spec === 'string' ? fields.spec.replace(INVISIBLE, '') : '';
    const fileList = fields.files;
    const files = new Set<string>(Array.isArray(fileList) ? fileList.filter((f: unknown) => typeof f === 'string') : []);
    const sourceList = fields.sources;
    const sourceLines = new Map<string, string[]>();
    for (const s of Array.isArray(sourceList) ? sourceList : []) {
      if (!isPlain(s)) continue;
      const { path, text } = s;
      if (typeof path === 'string' && typeof text === 'string' && !sourceLines.has(path)) sourceLines.set(path, normalise(text).split('\n'));
    }
    const sources = [...sourceLines].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, lines]) => ({ path, lines }));
    const candidates = specCodeNames(spec);
    const named = candidates.filter((c) => c.kind === 'name').map((c) => c.name);
    const { heads, uses } = indexSources(sources, named);
    const defsOf = (c: Candidate): Definition[] => (c.kind === 'path' ? [] : heads.get(candidateKey(c)) || []);
    const locate = (c: Candidate): string => {
      if (c.kind === 'path') return files.has(c.name) ? 'tracked file' : 'not found';
      const defs = defsOf(c);
      if (!defs.length) return 'not found';
      const shown = defs.slice(0, 3).map((d) => `${d.path}:${d.index + 1}`).join(', ');
      return defs.length > 3 ? `${shown}, and ${defs.length - 3} more` : shown;
    };

    const specLines = normalise(spec).split('\n');
    const steps = ioTraceSteps(spec);
    const definitions = candidates.filter((c) => c.kind !== 'path').flatMap((c) => {
      const defs = defsOf(c);
      return defs.slice(0, 3).map((d, i) => definitionEntry(c, d, sourceLines.get(d.path) ?? [], i === 2 ? defs.length - 3 : 0));
    });
    // A name with a definition: its first definition heads the entry.
    const callers = candidates.filter((c) => c.kind === 'name').flatMap((c) => {
      const [first] = defsOf(c);
      return first ? [callersEntry(c, first, uses.get(c.name) ?? [], sourceLines)] : [];
    });
    const fileEntries = candidates.filter((c) => c.kind === 'path' && files.has(c.name)).map((c) => {
      const origin = { path: 'spec.md', line: c.line };
      return { label: `File \`${c.name}\``, origin, lines: [packLine(`- \`${c.name}\``, origin)] };
    });
    const missing = candidates.filter((c) => (c.kind === 'path' ? !files.has(c.name) : !defsOf(c).length));
    const [firstMissing] = missing;
    const notFound = firstMissing ? [{
      label: 'Not found list',
      origin: { path: 'spec.md', line: firstMissing.line },
      lines: [packLine(PACK_NOT_FOUND), packLine(''), ...missing.map((c) => packLine(`- \`${c.name}\``, { path: 'spec.md', line: c.line }))],
    }] : [];
    const sections: PackSection[] = [
      { title: 'I/O trace', entries: (steps || []).map((s) => traceEntry(s, specLines, locate)), empty: steps ? "The spec's I/O trace has no numbered step." : 'The spec has no I/O trace.' },
      { title: 'Definitions', entries: definitions },
      { title: 'Callers', entries: callers },
      { title: 'Files', entries: fileEntries, joined: true },
      { title: 'Not found', entries: notFound },
    ];

    const header = [packLine('# Context pack'), packLine(''), packLine(PACK_BUILT), packLine(''), packLine(cap.line)];
    const bytes = (lines: readonly PackLine[]): number => Buffer.byteLength(lines.map((l) => l.text).join('\n'), 'utf8');
    let total = bytes(header);
    const dropped: PackEntry[] = [];
    for (const e of sections.flatMap((s) => s.entries)) {
      const size = bytes(e.lines);
      e.kept = total + size <= limit;
      if (e.kept) total += size;
      else dropped.push(e);
    }
    const lines = [...header];
    for (const { title, entries, empty = 'None.', joined } of sections) {
      lines.push(packLine(''), packLine(`## ${title}`), packLine(''));
      const kept = entries.filter((e) => e.kept);
      kept.forEach((e, i) => lines.push(...(i && !joined ? [packLine('')] : []), ...e.lines));
      if (!kept.length) lines.push(packLine(entries.length ? PACK_LEFT_OUT : empty));
    }
    if (dropped.length) {
      lines.push(packLine(''), packLine('## Left out'), packLine(''), packLine('The size cap left these out. Read them in the worktree:'), packLine(''));
      for (const e of dropped) lines.push(packLine(`- ${e.label}`, e.origin));
    }
    const text = `${lines.map((l) => l.text).join('\n')}\n`;
    const labels = dropped.map((e) => e.label);
    const secrets = packSecrets(lines, text);
    if (secrets.length) return { text: null, reason: 'secret', secrets, dropped: labels, limit };
    return { text, reason: null, secrets: [], dropped: labels, limit };
  } catch {
    return { text: null, reason: 'error', secrets: [], dropped: [], limit: null };
  }
}

/** The sentence spec-done appends to its report for a contextPack result: '' when the pack has text, else why it is not written. */
export function contextPackNote(result: unknown): string {
  const why = (text: string): string => ` context.md not written: ${text}.`;
  try {
    if (!isPlain(result)) return why('the pack could not be built');
    if (typeof result.text === 'string') return '';
    if (result.reason === 'off') return why('contextPack.maxBytes is 0');
    if (result.reason !== 'secret') return why('the pack could not be built');
    const hits = (Array.isArray(result.secrets) ? result.secrets : []).filter(isPlain).map((h) => `${h.rule} at ${h.path}:${h.line}`);
    if (!hits.length) return why('the secrets scan found a likely secret');
    const more = hits.length > 5 ? `, and ${hits.length - 5} more` : '';
    return why(`the secrets scan found ${hits.slice(0, 5).join(', ')}${more}`);
  } catch {
    return why('the pack could not be built');
  }
}
