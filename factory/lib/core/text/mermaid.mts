// Part of factory/lib/core.mts: the text area (#578), whose public names text/index.mts lists.
// The mermaid blocks of a Markdown document: each block's diagram type, and the flowchart syntax that breaks mermaid 11.17.2.
// Callers import from core.mts, not from here.
import { fenced } from '../markdown.mts';
import { lintFlowchart, lintSequence } from './diagram-lines.mts';

// ---------------------------------------------------------------- docs: mermaid blocks and relative links

// The words the detectors of mermaid 11.17.2 match, for the diagrams packages/mermaid/src/diagram-api/diagram-orchestration.ts
// registers; zenuml is the external plugin's.
const MERMAID_KINDS = new Set(`C4Context C4Container C4Component C4Dynamic C4Deployment kanban classDiagram classDiagram-v2 erDiagram gantt info pie
  requirement requirementDiagram sequenceDiagram flowchart flowchart-elk graph timeline gitGraph stateDiagram stateDiagram-v2 journey quadrantChart
  sankey sankey-beta packet packet-beta xychart xychart-beta block block-beta mindmap architecture architecture-beta radar radar-beta treemap
  treemap-beta zenuml swimlane-beta treeView-beta eventmodeling ishikawa ishikawa-beta venn-beta wardley-beta cynefin-beta railroad-beta
  railroad-ebnf-beta railroad-abnf-beta railroad-peg-beta`.split(/\s+/));
const FLOWCHART_KINDS = new Set(['flowchart', 'flowchart-elk', 'graph']);
const MERMAID_FENCE = /^[ \t]*(?:`{3,}|~{3,})[ \t]*mermaid(?:[ \t]|$)/;
const KIND_FIX = 'Start the block with a diagram type such as flowchart LR or sequenceDiagram.';

/** The index of a mermaid body's kind line, past blank lines, YAML frontmatter, %% lines and %%{ directives; -1 when there is none. */
function kindLineIndex(lines: readonly string[]): number {
  // Every read is at an index below lines.length, so `?? ''` never applies.
  let i = 0;
  while (i < lines.length && !(lines[i] ?? '').trim()) i++;
  if (lines[i]?.trim() === '---') {
    do i++; while (i < lines.length && (lines[i] ?? '').trim() !== '---');
    i++;
  }
  for (; i < lines.length; i++) {
    const t = (lines[i] ?? '').trim();
    if (t && !t.startsWith('%%')) return i;
    if (t.startsWith('%%{') && !t.includes('}%%')) {
      do i++; while (i < lines.length && !(lines[i] ?? '').includes('}%%'));
    }
  }
  return -1;
}

/**
 * The problems in every mermaid block of a Markdown text, each prefixed `Line F (mermaid block K, line N): `, where F is the
 * line in the text and N the line in the block, as GitHub's "Parse error on line N" counts. Sequence blocks get the same rules
 * as a pull request's sequence diagram, flowcharts the `end` rule and flowchartSyntax, other known kinds nothing.
 * It reads mermaid 11.17.2's rules; it does not prove a diagram renders. "Known gaps" in factory/DESIGN.md lists its limits.
 */
export function lintMermaid(text: unknown): string[] {
  const lines = fenced(typeof text === 'string' ? text : '', true);
  const problems: string[] = [];
  let k = 0;
  for (const [opener, l] of lines.entries()) {
    if (!l.opens || !MERMAID_FENCE.test(l.line)) continue;
    let end = opener + 1;
    while (end < lines.length && lines[end]?.inFence && !lines[end]?.opens) end++;
    // `end` is past the closing line, unless the last fence never closes.
    const closed = end < lines.length || !lines.unclosed;
    const body = lines.slice(opener + 1, closed ? end - 1 : end).map((b) => b.line);
    const block = ++k;
    const at = (n: number): string => `Line ${opener + 1 + n} (mermaid block ${block}, line ${n}): `;
    problems.push(...lintBlock(body, at));
  }
  return problems;
}

function lintBlock(body: readonly string[], at: (n: number) => string): string[] {
  const kindAt = kindLineIndex(body);
  // The pattern matches every string, so `?? ''` applies only when there is no kind line.
  const word = kindAt < 0 ? '' : (body[kindAt] ?? '').trim().match(/^[^\s;]*/)?.[0] ?? '';
  if (!word) return [`${at(1)}The block has no diagram type, so it renders as an error. ${KIND_FIX}`];
  if (!MERMAID_KINDS.has(word)) return [`${at(kindAt + 1)}"${word}" is not a mermaid diagram type, so the block renders as an error. ${KIND_FIX}`];
  const blanked = body.map((line, i) => (i < kindAt ? '' : line));
  if (word === 'sequenceDiagram') return lintSequence(blanked.join('\n'), at);
  if (FLOWCHART_KINDS.has(word)) return [...lintFlowchart(blanked.join('\n'), at), ...flowchartSyntax(blanked, kindAt, at)];
  return [];
}

/** A label opener and the closers it accepts. */
type FlowShape = [string, string[]];

// Label openers, longest first, with the closers each accepts (the first is the one a fix names).
const FLOW_SHAPES: FlowShape[] = [
  ['(((', [')))']], ['[[', [']]']], ['[(', [')]']], ['[/', ['/]', '\\]']], ['[\\', ['\\]', '/]']], ['((', ['))']], ['([', ['])']],
  ['(-', ['-)']], ['{{', ['}}']], ['[', [']']], ['(', [')']], ['{', ['}']],
];
const FLOW_STRAY = new Set(['(', ')', '[', ']', '{', '}', '|', '"']);
const FLOW_SKIPPED = new Set(['style', 'classDef', 'class', 'linkStyle', 'click']);
const FLOW_END_LINE = /^end(?:\s*;)?\s*(?:%%.*)?$/;
const CLASS_NAME = /[\w-]+/y; // sticky, so a name is read at a position without copying the line
const MD_OPEN = '"`';
const MD_CLOSE = '`"';
const isWordChar = (c: string | undefined): boolean => c !== undefined && /\w/.test(c);
const stringCloser = (mode: string): string => (mode === 'md' ? MD_CLOSE : '"');
// The length of the run of one repeated character starting at j.
const runLength = (line: string, j: number): number => { let r = 1; while (line[j + r] === line[j]) r++; return r; };

/** What flowchartSyntax's scan is inside. */
type FlowMode = 'out' | 'label' | 'string' | 'md' | 'meta' | 'edge';
/** An open label: its closers, the line it opened on, whether its text is quoted, and whether a stray was reported. */
interface FlowLabel { closers: string[]; n: number; state: 'start' | 'unquoted' | 'quoted'; reported: boolean }
/** An open string: the line it opened on and the mode it returns to. */
interface FlowString { n: number; parent: 'out' | 'label' }
/** Open edge text: the character that closes it, and the line of an open quote, or null. */
interface FlowEdge { close: string; quote: number | null }

/**
 * Flowchart syntax that breaks mermaid 11.17.2 (read from packages/mermaid/src/diagrams/flowchart/parser/flow.jison):
 * a bracket, brace, pipe or quote inside an unquoted label (F1), a closer with no shape open (F3), a label or string never
 * closed (F4), subgraph and end lines that do not pair (F5), and a class with no classDef (F6). One left-to-right scan
 * from the line after the kind line, so labels, strings and edge text may run across lines.
 */
function flowchartSyntax(lines: readonly string[], kindAt: number, at: (n: number) => string): string[] {
  const scanned: string[] = [];
  const defined = new Set(['default']);
  for (const line of lines) {
    const m = line.trim().match(/^classDef\s+([\w,-]+)/);
    if (m) for (const name of (m[1] ?? '').split(',')) defined.add(name);
  }
  const used = new Map<string, number>(); // class name to the line of its first use
  const use = (name: string, n: number): void => { if (!used.has(name)) used.set(name, n); };
  const subgraphs: number[] = [];
  let mode: FlowMode = 'out'; // out, label, string, md, meta, edge
  // Each of label, str and edge is read only in its own mode, which is entered only after it is set: these first values are never read.
  let label: FlowLabel = { closers: [], n: 0, state: 'start', reported: false }; // { closers, n, state: start | unquoted | quoted, reported }
  let str: FlowString = { n: 0, parent: 'out' }; // { n, parent: out | label }
  let edge: FlowEdge = { close: '-', quote: null }; // { close: '-' | '=' | '.', quote: line of an open quote, or null }
  let skipTo: string | null = null;
  for (let i = kindAt + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const n = i + 1;
    if (skipTo) { if (line.includes(skipTo)) skipTo = null; continue; }
    let j = 0;
    // Returns the mode it opens, so the checker sees every mode the scan can be in.
    const openString = (parent: FlowString['parent']): 'md' | 'string' => {
      str = { n, parent };
      const opened = line.startsWith(MD_OPEN, j) ? 'md' : 'string';
      j += opened === 'md' ? 2 : 1;
      return opened;
    };
    if (mode === 'out') {
      const t = line.trim();
      if (t.startsWith('%%')) {
        if (t.startsWith('%%{') && !t.includes('}%%')) skipTo = '}%%';
        continue;
      }
      const first = t.split(/\s/, 1)[0] ?? '';
      if (FLOW_SKIPPED.has(first) || t.startsWith('accTitle') || t.startsWith('accDescr')) {
        const cls = first === 'class' && t.match(/^class\s+\S+\s+([\w-]+)/);
        if (cls) use(cls[1] ?? '', n);
        if (/^accDescr\s*\{/.test(t) && !t.includes('}')) skipTo = '}';
        continue;
      }
      if (FLOW_END_LINE.test(t)) {
        if (subgraphs.length) subgraphs.pop();
        else scanned.push(`${at(n)}"end" closes no open subgraph, so the diagram breaks. Delete it, or add the subgraph it closes.`);
        continue;
      }
      if (/^subgraph(?:\s|$)/.test(t)) subgraphs.push(n);
    }
    while (j < line.length) {
      const c = line.charAt(j);
      if (mode === 'string' || mode === 'md') {
        const closer = stringCloser(mode);
        if (line.startsWith(closer, j)) { j += closer.length; mode = str.parent; } else j++;
      } else if (mode === 'meta') {
        if (c === '}') mode = 'out';
        j++;
      } else if (mode === 'edge') {
        j = scanEdge(line, j, edge, n);
        if (j < 0) { j = -j; mode = 'out'; }
      } else if (mode === 'label') {
        const closer = label.closers.find((x) => line.startsWith(x, j));
        if (closer) { mode = 'out'; j += closer.length; continue; }
        if (label.state === 'start' && c === '"') { label.state = 'quoted'; mode = openString('label'); continue; }
        j++;
        if (label.reported || c === ' ' || c === '\t') continue;
        if (label.state === 'start') label.state = 'unquoted';
        const stray = label.state === 'quoted' ? '"' : FLOW_STRAY.has(c) && c;
        if (stray) {
          label.reported = true;
          scanned.push(`${at(n)}The character ${stray} inside an unquoted label breaks the diagram. Quote the whole label, as in id["text"].`);
        }
      } else {
        if (line.startsWith('%%', j)) break;
        if (line.startsWith('@{', j)) { mode = 'meta'; j += 2; continue; }
        if (line.startsWith(':::', j)) {
          CLASS_NAME.lastIndex = j + 3;
          const name = CLASS_NAME.exec(line);
          if (name) use(name[0], n);
          j += 3 + (name ? name[0].length : 0);
          continue;
        }
        if (c === '"') { mode = openString('out'); continue; }
        const shape: FlowShape | null = FLOW_SHAPES.find(([open]) => line.startsWith(open, j))
          ?? (c === '|' ? ['|', ['|']] : c === '>' && isWordChar(line[j - 1]) ? ['>', [']']] : null);
        if (shape) {
          label = { closers: shape[1], n, state: 'start', reported: false };
          mode = 'label';
          j += shape[0].length;
          continue;
        }
        if (c === ')' || c === ']' || c === '}') {
          scanned.push(`${at(n)}The character ${c} closes no open shape, so the diagram breaks. Delete it, or open the shape it closes.`);
          j++;
          continue;
        }
        if (c === '-' || c === '=') {
          const opened = edgeOpener(line, j);
          if (opened) { edge = { close: opened.close, quote: null }; mode = 'edge'; }
          j += opened ? opened.length : runLength(line, j);
          continue;
        }
        j++;
      }
    }
  }
  const unclosed = (n: number, closer: string): string => `${at(n)}This line opens a label or string that is never closed, so the diagram breaks. Close it with ${closer}.`;
  if (mode === 'string' || mode === 'md') scanned.push(unclosed(str.n, stringCloser(mode)));
  else if (mode === 'label') scanned.push(unclosed(label.n, label.closers[0] ?? ''));
  else if (mode === 'edge' && edge.quote !== null) scanned.push(unclosed(edge.quote, '"'));
  for (const n of subgraphs) scanned.push(`${at(n)}This subgraph is never closed, so the diagram breaks. Add an end line after its contents.`);
  for (const [name, n] of used) {
    if (!defined.has(name)) scanned.push(`${at(n)}Class "${name}" has no classDef, so the node renders without the style. Add classDef ${name} with a style, or fix the name.`);
  }
  return scanned;
}

// Edge text opens at a run of exactly two - or = then a space or tab (A -- text --> B, A == text ==> B), or at one - then dots
// not followed by - (A -. text .-> B). Returns the opener's length and the character that closes it.
function edgeOpener(line: string, j: number): { length: number; close: string } | null {
  const c = line.charAt(j);
  const r = runLength(line, j);
  if (line[j - 1] === c) return null;
  if (r === 2 && (line[j + 2] === ' ' || line[j + 2] === '\t')) return { length: 2, close: c };
  if (c === '-' && r === 1 && line[j + 1] === '.') {
    const dots = runLength(line, j + 1);
    if (line[j + 1 + dots] !== '-') return { length: 1 + dots, close: '.' };
  }
  return null;
}

// One step through edge text: only quotes are read, and with none open, two or more of the opener's character (or dots then -)
// close it. Returns the next position, negated when the edge text closed there.
function scanEdge(line: string, j: number, edge: FlowEdge, n: number): number {
  const c = line.charAt(j);
  if (c === '"') edge.quote = edge.quote === null ? n : null;
  if (c === '"' || edge.quote !== null || c !== edge.close) return j + 1;
  const r = runLength(line, j);
  const closes = c === '.' ? line[j + r] === '-' : r >= 2;
  return closes ? -(j + r) : j + r;
}
