// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { LINE_BREAKERS, sha256 } from '../base.mts';
import { globMatcher } from '../paths.mts';
import { scanSecrets } from '../secrets.mts';
import { FILE_RUN, trimDots } from '../spec/index.mts';
import { byCodeUnit, isPlain, stringList } from '../values.mts';
import { TOKEN_RUN } from '../markdown.mts';
import { ATLAS_SKIPPED, SPECIFIER, UTF8, atlasSourceBytes, foldCrlf, isSourcePath, latin1, resolveSpecifier, slopOf, specifierTargets } from './atlas.mts';
import { bodyEnd, headOf, lineAt } from './source-heads.mts';

// ---------------------------------------------------------------- gardener (#113)

// The most unused names one ticket proposes, and the most mentions its body lists.
const GARDENER_MAX_NAMES = 10;
const GARDENER_MAX_MENTIONS = 10;
// GitHub refuses a title over 256 characters; a long path is cut from the left to its last GARDENER_TITLE_TAIL code units.
const GARDENER_TITLE_MAX = 200;
const GARDENER_TITLE_TAIL = 150;
// Files whose tokens are uses and whose imports count, though they are never proposed.
const MARKUP_EXTENSIONS = ['.vue', '.svelte', '.astro', '.html', '.htm'];
// Ambient declaration files, loaded by the compiler without an import.
const DECLARATION_ENDINGS = ['.d.ts', '.d.mts', '.d.cts'];
// TypeScript imports a .ts file under its .js name: a specifier ending in one of these also reaches the TS twins.
const JS_EXTENSION = /\.(?:js|mjs|cjs|jsx)$/;
const TS_EXTENSIONS = ['.ts', '.mts', '.cts', '.tsx'];
const DEFAULT_EXPORT = /^export[ \t]+default[ \t]/;
// A column-0 TypeScript declaration the atlas head does not read: its name keeps its file alive, but is never proposed.
const TYPE_HEAD = /^(?:(?:export[ \t]+)?(?:default[ \t]+)?(?:declare[ \t]+)?(?:abstract[ \t]+)?(?:const[ \t]+)?(?:interface|type|enum|namespace|class|function)[ \t]+([A-Za-z_$][\w$]*)|(?:export[ \t]+)?(?:declare[ \t]+)?(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)[ \t]*:)/;
// A file name another file can hold as one FILE_RUN; any other file name is never matched, so never a dead file.
const FILE_NAME = /^[\w$.-]+$/;
const GARDENER_FILE_EVIDENCE = 'Nothing imports it, it does not start with a `#!` line, no other tracked file names it, and no other file uses any of its names.';
const GARDENER_NAMES_EVIDENCE = 'No tracked code or markup file uses these names outside a line that declares them.';
const GARDENER_CANNOT_SEE = [
  '## What the scan cannot see',
  '',
  '- Access by a computed name, such as `obj[name]` or `import(variable)`.',
  "- Files loaded by listing a folder, or by a framework's or tool's naming convention.",
  "- Imports through a path alias or a package name, when no other file uses any of the file's names.",
  '- Use by another project, a deployed config, or a command typed outside the repository.',
];
const GARDENER_TO_DO = [
  '## What to do',
  '',
  "Delete what is listed above, and anything only it uses. Change nothing else: behaviour must stay the same and the existing tests must pass unchanged. If it is used in a way the scan cannot see, close this ticket without merging: it will not be filed again while the same names, or the same file, are unused. To stop a path being proposed, add it to the gardener's `keep` list.",
];

/** A name a gardener proposal deletes, at its 1-based line. */
export interface GardenerName {
  name: string;
  line: number;
}

/** One gardener proposal: a dead file, or a file's unused names, as a ticket with its key, title and body. */
export interface GardenerProposal {
  key: string;
  recurring: boolean;
  title: string;
  body: string;
  kind: 'file' | 'names';
  path: string;
  names: GardenerName[];
  lines: number;
}

/** A proposal before its body is written. */
interface GardenerDraft extends Omit<GardenerProposal, 'body'> {
  body: null;
}

/** What gardenerProposals gives. */
export interface GardenerResult {
  proposals: GardenerProposal[];
  withheld: number;
  withheldPaths: string[];
  reason: 'error' | null;
}

/** A column-0 name of a use file: its 1-based line, and whether it may be proposed. */
interface GardenerHead {
  line: number;
  proposable: boolean;
}

const fileNameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const isMarkupPath = (path: string): boolean => MARKUP_EXTENSIONS.some((e) => path.endsWith(e));
const addCount = (counts: Map<string, number>, key: string, n = 1): Map<string, number> => counts.set(key, (counts.get(key) ?? 0) + n);

/** Never proposed, as a tool loads it by convention: a declaration file, a `.config.` file, or a dot file or folder. */
function loadedByConvention(path: string): boolean {
  const name = fileNameOf(path);
  return DECLARATION_ENDINGS.some((e) => name.endsWith(e)) || name.includes('.config.') || path.split('/').some((part) => part.startsWith('.'));
}

/**
 * The tracked paths the gardener reads: each string path once, sorted by code unit, minus the empty string, paths
 * holding a LINE_BREAKERS character, and `.factory/` and `factory/jobs/`. Never throws: [] for anything but an array.
 */
export function gardenerPaths(files: unknown): string[] {
  try {
    if (!Array.isArray(files)) return [];
    const list: unknown[] = files;
    const kept = list.filter((p): p is string => typeof p === 'string' && p !== '' && p.search(LINE_BREAKERS) < 0 && !ATLAS_SKIPPED.some((s) => p.startsWith(s)));
    return [...new Set(kept)].sort(byCodeUnit);
  } catch {
    return [];
  }
}

/**
 * One use file's lines read for the gardener: its column-0 names, each at its first head with whether it may be
 * proposed (not a default export, not a TYPE_HEAD name), each token's use count (a token on a line whose head declares
 * it is not a use), and its relative specifiers.
 */
function gardenerScan(lines: readonly string[]): { names: Map<string, GardenerHead>; uses: Map<string, number>; specifiers: string[] } {
  const names = new Map<string, GardenerHead>();
  const uses = new Map<string, number>();
  const specifiers: string[] = [];
  lines.forEach((line, index) => {
    const head = headOf(line);
    const declared = head?.kind === 'name' ? head.name : null;
    const typed = declared === null ? line.match(TYPE_HEAD) : null;
    const name = declared ?? (typed && (typed[1] ?? typed[2]));
    if (name && !names.has(name)) names.set(name, { line: index + 1, proposable: declared !== null && !DEFAULT_EXPORT.test(line) });
    for (const [token] of line.matchAll(TOKEN_RUN)) if (token !== declared) addCount(uses, token);
    // Group 2 takes part in every match.
    for (const [, , specifier] of line.matchAll(SPECIFIER)) if (specifier !== undefined) specifiers.push(specifier);
  });
  return { names, uses, specifiers };
}

/** The candidates a relative specifier of the file at `path` reaches: specifierTargets, plus the TS twins of a .js path. */
function gardenerTargets(path: string, specifier: string, candidates: ReadonlySet<string>): string[] {
  const r = resolveSpecifier(path, specifier);
  if (r === null) return [];
  const twins = JS_EXTENSION.test(r) ? TS_EXTENSIONS.map((e) => r.replace(JS_EXTENSION, e)).filter((p) => candidates.has(p)) : [];
  return [...specifierTargets(r, candidates), ...twins];
}

/** The title of a proposal, at most GARDENER_TITLE_MAX code units: the names, else their count, then a cut path. */
function gardenerTitle(kind: GardenerProposal['kind'], path: string, names: readonly string[]): string {
  const n = names.length;
  const full = (p: string): string => `Delete unused names in ${p}: ${names.join(', ')}`;
  const counted = (p: string): string => `Delete ${n} unused ${n === 1 ? 'name' : 'names'} in ${p}`;
  const form = kind === 'file' ? (p: string): string => `Delete unused file: ${p}` : full(path).length <= GARDENER_TITLE_MAX ? full : counted;
  if (form(path).length <= GARDENER_TITLE_MAX) return form(path);
  const tail = path.slice(-GARDENER_TITLE_TAIL);
  const low = tail.charCodeAt(0) >= 0xdc00 && tail.charCodeAt(0) <= 0xdfff;
  return form(`...${low ? tail.slice(1) : tail}`);
}

/** The body of a proposal: what to delete, the evidence, the mentions to update, what the scan cannot see, what to do. */
function gardenerBody(p: GardenerDraft, searched: number, mentions: readonly string[]): string {
  const what = p.kind === 'file'
    ? [`- \`${p.path}\` (${p.lines} ${p.lines === 1 ? 'line' : 'lines'})`]
    : [`In \`${p.path}\`:`, '', ...p.names.map((n) => `- \`${n.name}\` (line ${n.line})`)];
  const evidence = p.kind === 'file' ? GARDENER_FILE_EVIDENCE : GARDENER_NAMES_EVIDENCE;
  const more = mentions.length - GARDENER_MAX_MENTIONS;
  const also = mentions.length
    ? ['## Also named in', '', 'Update these in the same change:', '', ...mentions.slice(0, GARDENER_MAX_MENTIONS).map((m) => `- \`${m}\``), ...(more > 0 ? [`- and ${more} more`] : []), '']
    : [];
  return ['## What to delete', '', ...what, '', '## Evidence', '', `${evidence} Code and markup files searched, tests included: ${searched}.`, '', ...also, ...GARDENER_CANNOT_SEE, '', ...GARDENER_TO_DO].join('\n');
}

/** A proposal, its key a hash of its path (and of its names, sorted by code unit, for a names proposal). */
function gardenerProposal(kind: GardenerProposal['kind'], path: string, names: GardenerName[], lines: number): GardenerDraft {
  const hashed = kind === 'file' ? path : [path, ...names.map((n) => n.name).sort(byCodeUnit)].join('\n');
  return { key: `gardener:${kind}:${sha256(hashed).slice(0, 12)}`, recurring: false, title: gardenerTitle(kind, path, names.map((n) => n.name)), body: null, kind, path, names, lines };
}

const proposalOrder = (a: GardenerDraft, b: GardenerDraft): number => (a.kind === b.kind ? 0 : a.kind === 'file' ? -1 : 1) || b.lines - a.lines || byCodeUnit(a.path, b.path);

/**
 * The gardener's proposals for deleting dead code, from `input` `{ files, sources }` (sources `[{ path, bytes }]`,
 * bytes a Uint8Array; a source is read when gardenerPaths(files) keeps its path, the first per path). Code files
 * (JavaScript and TypeScript) and markup files are use files: their whole tokens are uses, except a token on a line
 * whose column-0 head declares it. A candidate is a code file matching none of cfg.slop.testPaths, cfg.slop.generated
 * and src.keep, and not loaded by convention. A dead file is a candidate no relative specifier reaches, with no `#!`
 * line, whose file name no other read file holds as a run, and none of whose names another use file uses; other
 * candidates give their unused proposable names, at most GARDENER_MAX_NAMES. Proposals whose text holds a likely
 * secret are withheld, and their paths listed unless the path holds the match. Returns `{ proposals, withheld,
 * withheldPaths, reason }`, files first, then by lines descending and path; reason is null, or 'error' when a throw
 * was caught. Pure; never throws.
 */
export function gardenerProposals(input: unknown, cfg: unknown, src: unknown): GardenerResult {
  try {
    const fields = isPlain(input) ? input : {};
    const slop = slopOf(cfg);
    const keep = isPlain(src) && Array.isArray(src.keep) ? stringList(src.keep) : [];
    const skipped = globMatcher([...stringList(slop.testPaths), ...stringList(slop.generated), ...keep]);
    const bytesOf = atlasSourceBytes(fields.sources);
    const read = gardenerPaths(fields.files).flatMap((path) => {
      const bytes = bytesOf.get(path);
      if (!bytes) return [];
      const folded = foldCrlf(bytes);
      const use = isSourcePath(path) || isMarkupPath(path);
      return [{ path, use, text: use ? UTF8.decode(folded) : latin1(folded) }];
    });
    const candidatePaths = new Set(read.filter((f) => isSourcePath(f.path) && !skipped(f.path) && !loadedByConvention(f.path)).map((f) => f.path));
    const uses = new Map<string, number>();
    const reached = new Set<string>();
    const candidates = [];
    for (const f of read.filter((r) => r.use)) {
      const lines = f.text.split('\n');
      const scan = gardenerScan(lines);
      for (const [token, n] of scan.uses) addCount(uses, token, n);
      for (const s of scan.specifiers) for (const p of gardenerTargets(f.path, s, candidatePaths)) reached.add(p);
      // A candidate keeps only its own uses of its own names, so condition (d) is the total less these.
      if (candidatePaths.has(f.path)) candidates.push({ ...f, lines, names: scan.names, own: new Map([...scan.names.keys()].map((n) => [n, scan.uses.get(n) ?? 0])) });
    }
    // For each candidate file name, up to two distinct read files holding it as a run: enough to know whether another does.
    const fileNames = new Set(candidates.map((c) => fileNameOf(c.path)));
    const holders = new Map<string, Set<string>>();
    for (const f of read) {
      for (const [run] of f.text.matchAll(FILE_RUN)) {
        const name = trimDots(run);
        if (!fileNames.has(name)) continue;
        let held = holders.get(name);
        if (!held) holders.set(name, held = new Set());
        if (held.size < 2) held.add(f.path);
      }
    }
    const named = (c: { path: string }): boolean => !FILE_NAME.test(fileNameOf(c.path)) || [...(holders.get(fileNameOf(c.path)) ?? [])].some((p) => p !== c.path);
    const usedElsewhere = (c: { own: Map<string, number> }): boolean => [...c.own].some(([name, own]) => (uses.get(name) ?? 0) > own);
    const proposals: GardenerDraft[] = [];
    for (const c of candidates) {
      if (!reached.has(c.path) && !lineAt(c.lines, 0).startsWith('#!') && !named(c) && !usedElsewhere(c)) {
        const breaks = c.lines.length - 1;
        proposals.push(gardenerProposal('file', c.path, [], breaks + (c.text !== '' && !c.text.endsWith('\n') ? 1 : 0)));
        continue;
      }
      const unused = [...c.names].filter(([name, n]) => n.proposable && !uses.get(name)).slice(0, GARDENER_MAX_NAMES);
      if (!unused.length) continue;
      const lines = unused.reduce((sum, [, n]) => sum + bodyEnd(c.lines, n.line - 1) - (n.line - 1), 0);
      proposals.push(gardenerProposal('names', c.path, unused.map(([name, n]) => ({ name, line: n.line })), lines));
    }
    // Mentions: the read files that are not use files holding a proposed name as a token.
    const mentions = new Map(proposals.flatMap((p) => p.names.map((n) => [n.name, new Set<string>()] as const)));
    for (const f of read.filter((r) => !r.use)) for (const [token] of f.text.matchAll(TOKEN_RUN)) mentions.get(token)?.add(f.path);
    const searched = read.filter((r) => r.use).length;
    const kept: GardenerProposal[] = [];
    const withheldPaths = new Set<string>();
    let withheld = 0;
    for (const p of proposals.sort(proposalOrder)) {
      const mentioned = [...new Set(p.names.flatMap((n) => [...(mentions.get(n.name) ?? [])]))].sort(byCodeUnit);
      const proposal = { ...p, body: gardenerBody(p, searched, mentioned) };
      if (!scanSecrets(`${proposal.title}\n${proposal.body}`).length) {
        kept.push(proposal);
        continue;
      }
      withheld += 1;
      if (!scanSecrets(p.path).length) withheldPaths.add(p.path);
    }
    return { proposals: kept, withheld, withheldPaths: [...withheldPaths].sort(byCodeUnit), reason: null };
  } catch {
    return { proposals: [], withheld: 0, withheldPaths: [], reason: 'error' };
  }
}
