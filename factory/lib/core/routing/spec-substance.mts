// Part of factory/lib/core.mts: the routing area (#576), whose public names routing/index.mts lists.
// The substance hash of a spec: what it says, with what only rewords it removed.
// Callers import from core.mts, not from here.
import { sha256 } from '../base.mts';
import { CRITERION_ITEM, INDENTED, RUN_HEADING, SPEC_HEADING, fenced, headingText, spanRanges, specSections } from '../markdown.mts';

/**
 * 16 hex of what a spec says, with what only rewords it removed: the case of plain words, sentence punctuation and
 * paired emphasis at a word's edges, whitespace and line wrapping, list markers, a criterion's own id, the order of
 * sections, and the order of criteria (each with its indented content), Boundary probe rows within a table and decision
 * rows. Code spans, quoted strings, fences and every other word stay verbatim. null when the spec cannot be read (not a
 * string, an unclosed fence, two headings that read alike, nothing in it). Job 246's spec, "The normalisation
 * contract", is the rule; the version tag in the hash changes with it. Linear but for the sorts. Pure; never throws.
 */
export function specSubstance(spec: unknown): string | null {
  try {
    if (typeof spec !== 'string') return null;
    const text = spec.replace(/\r\n?/g, '\n');
    if (specSections(text).problems.length) return null;
    const sections = substanceSections(text);
    if (!sections) return null;
    const entries = sortedBy(sections, (s) => s.json).map((s) => [s.key, s.content]);
    return sha256(JSON.stringify(['substance-v1', entries])).slice(0, 16);
  } catch {
    return null;
  }
}

/** `list` sorted by the string `jsonOf` gives each item, compared with `<`. */
function sortedBy<T>(list: readonly T[], jsonOf: (item: T) => string): T[] {
  return list.map((item): [string, T] => [jsonOf(item), item]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, item]) => item);
}

// What the substance hash reads, as it goes into JSON: a word ('w'), code span ('c'), quoted string ('q') or table
// cell boundary ('p'); a block's tokens ('t') or a fence's lines ('f'); an order-free group ('g'); a section's key.
type SubstanceToken = readonly ['w' | 'c' | 'q', string] | readonly ['p'];
type BlockRead = readonly ['f', ...string[]] | readonly ['t', ...SubstanceToken[]];
type GroupRead = readonly ['g', ...BlockRead[]];
type SectionKey = readonly ['#0'] | readonly ['##', SubstanceToken[]] | readonly ['###', SubstanceToken[], SubstanceToken[]];

/** One block of a section as substanceSections reads it. */
interface SubstanceBlock {
  type: 'fence' | 'row' | 'title' | 'criterion' | 'item' | 'paragraph';
  lines: string[];
  indent: number;
  afterRow?: boolean;
}

/** One section as substanceSections reads it, before its blocks are read. */
interface SubstanceSection {
  key: SectionKey;
  json: string;
  blocks: SubstanceBlock[];
}

const ORDER_FREE_KEYS = ['acceptance criteria', 'boundary probes', 'decisions that are hard to reverse']
  .map((title) => JSON.stringify(['##', title.split(' ').map((w) => ['w', w])]));
const SUBSTANCE_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]*)?/;
const TABLE_ROW = /^[ \t]*\|/;
const SUBSTANCE_SEPARATOR = /^[ \t]*\|[-|: \t]*$/;
const TITLE_MARKUP = /^ {0,3}#{1,6}/;
const indentOf = (line: string): number => /^[ \t]*/.exec(line)?.[0].length ?? 0;

/**
 * The spec's sections, each `{ key, json, content }`, read by rows L1 to L8 of the contract: content is the section's
 * blocks in order, or its sorted groups in the three order-free sections. null when two section keys are equal.
 */
function substanceSections(text: string): { key: SectionKey; json: string; content: BlockRead[] | GroupRead[] }[] | null {
  const sections: SubstanceSection[] = [];
  let section: SubstanceSection | null = null;
  let parentTokens: SubstanceToken[] = [];
  let open: SubstanceBlock | null = null; // the paragraph or item block a plain line appends to
  let fence: SubstanceBlock | null = null;
  // The section's last block, which an indented line after blank lines may continue. A field, not a variable, because
  // `add` sets it and the type checker does not follow a closure's assignments.
  const tail: { last: SubstanceBlock | null } = { last: null };
  let blank = false;
  let before = ''; // what the line before was read as, for table separators and table groups
  let beforeThat = '';
  const add = (block: SubstanceBlock): SubstanceBlock => {
    if (!section) sections.push(section = { key: ['#0'], json: '["#0"]', blocks: [] });
    section.blocks.push(block);
    return (tail.last = block);
  };
  for (const { line: raw, inFence, opens } of fenced(text)) {
    const line = raw.trimEnd();
    let kind = '';
    const heading = inFence ? null : SPEC_HEADING.exec(line);
    if (inFence) {
      if (opens || !fence) fence = add({ type: 'fence', lines: [line], indent: indentOf(line) });
      else fence.lines.push(line);
      open = null;
    } else if (heading) {
      const tokens = substanceTokens(headingText(heading[2] ?? ''), false);
      const key: SectionKey = heading[1] === '##' ? ['##', tokens] : ['###', parentTokens, tokens];
      if (heading[1] === '##') parentTokens = tokens;
      sections.push(section = { key, json: JSON.stringify(key), blocks: [] });
      open = null;
      tail.last = null;
    } else if (line === '') {
      open = null;
    } else if (SUBSTANCE_SEPARATOR.test(line) && line.includes('-') && before === 'row' && beforeThat !== 'row' && beforeThat !== 'separator') {
      kind = 'separator';
      open = null;
    } else if (TABLE_ROW.test(line)) {
      add({ type: 'row', lines: [line], indent: indentOf(line), afterRow: before === 'row' || before === 'separator' });
      kind = 'row';
      open = null;
    } else if (RUN_HEADING.test(line)) {
      add({ type: 'title', lines: [line], indent: indentOf(line) });
      open = null;
    } else if (section?.json === ORDER_FREE_KEYS[0] && CRITERION_ITEM.test(line)) {
      open = add({ type: 'criterion', lines: [line], indent: 0 });
    } else if (SUBSTANCE_ITEM.test(line)) {
      open = add({ type: 'item', lines: [line], indent: indentOf(line) });
    } else if (open) {
      open.lines.push(line);
    } else if (blank && INDENTED.test(line) && (tail.last?.type === 'item' || tail.last?.type === 'criterion')) {
      tail.last.lines.push(line);
      open = tail.last;
    } else {
      open = add({ type: 'paragraph', lines: [line], indent: indentOf(line) });
    }
    if (!inFence) fence = null;
    blank = !inFence && line === '';
    [beforeThat, before] = [before, kind];
  }
  if (new Set(sections.map((s) => s.json)).size < sections.length) return null;
  return sections.map((s) => ({ key: s.key, json: s.json, content: ORDER_FREE_KEYS.includes(s.json) ? substanceGroups(s.blocks) : s.blocks.map((b) => substanceBlock(b)) }));
}

/**
 * The groups of an order-free section, sorted: an indented block joins the last group, and a column-0 row directly after
 * a row or separator of a table group joins it; anything else starts a group. A table keeps its first row first.
 */
function substanceGroups(blocks: readonly SubstanceBlock[]): GroupRead[] {
  const groups: { table: boolean; blocks: SubstanceBlock[] }[] = [];
  for (const block of blocks) {
    const group = groups.at(-1);
    if (group && (block.indent > 0 || (block.type === 'row' && group.table && block.afterRow))) group.blocks.push(block);
    else groups.push({ table: block.type === 'row', blocks: [block] });
  }
  const json = (v: unknown): string => JSON.stringify(v);
  return sortedBy(groups.map(({ table, blocks: list }): GroupRead => {
    const read = list.map((b) => substanceBlock(b));
    return ['g', ...(table ? [...read.slice(0, 1), ...sortedBy(read.slice(1), json)] : read)];
  }), json);
}

/** A block as the hash reads it: `['f', ...lines]` for a fence, else `['t', ...tokens]` of its text without its markup. */
function substanceBlock(block: SubstanceBlock): BlockRead {
  if (block.type === 'fence') return ['f', ...block.lines];
  // Every block is made with its first line.
  const [first = '', ...rest] = block.lines;
  return ['t', ...substanceTokens([withoutMarkup(block.type, first), ...rest].join('\n'), block.type === 'row')];
}

const DASHES = String.fromCharCode(0x2013, 0x2014);

/** A block's first line without the markup its kind has: a list marker and checkbox, a criterion's id, a `#` run, a row's outer pipes. */
function withoutMarkup(type: SubstanceBlock['type'], line: string): string {
  if (type === 'item') return line.replace(SUBSTANCE_ITEM, '');
  if (type === 'title') return line.replace(TITLE_MARKUP, '');
  if (type === 'row') {
    const inner = line.trim().slice(1);
    return inner.endsWith('|') && inner.at(-2) !== '\\' ? inner.slice(0, -1) : inner;
  }
  if (type !== 'criterion') return line;
  // The id's own markup, by an index walk: its closing bold, one separator before a space, the bold after that, the gaps.
  // A criterion block is made only from a line CRITERION_ITEM matches.
  const rest = line.slice(CRITERION_ITEM.exec(line)?.[0].length ?? 0);
  const gap = (at: number): number => { while (rest[at] === ' ' || rest[at] === '\t') at++; return at; };
  const ends = (at: number): boolean => at >= rest.length || rest[at] === ' ' || rest[at] === '\t';
  let i = gap(rest.startsWith('**') ? 2 : 0);
  if (i < rest.length && `:.-${DASHES}`.includes(rest.charAt(i)) && (ends(i + 1) || rest[i + 1] === '*')) {
    i++;
    if (rest.startsWith('**', i) && ends(i + 2)) i += 2;
  }
  return rest.slice(gap(i));
}

/** A code span's or quoted string's body: each line break and the indent after it read as one space. */
const flatBody = (body: string): string => body.replace(/\n[ \t]*/g, ' ');

/** The tokens of a block's text: code spans, cell boundaries (`row` only), quoted strings, then words. */
function substanceTokens(text: string, row: boolean): SubstanceToken[] {
  const tokens: SubstanceToken[] = [];
  const plain = (from: number, to: number): void => {
    let start = from;
    if (row) {
      for (let i = from; i < to; i++) {
        if (text[i] !== '|' || text[i - 1] === '\\') continue;
        quotedTokens(text.slice(start, i), tokens);
        tokens.push(['p']);
        start = i + 1;
      }
    }
    quotedTokens(text.slice(start, to), tokens);
  };
  let from = 0;
  for (const span of spanRanges(text)) {
    plain(from, span.at);
    tokens.push(['c', flatBody(span.body)]);
    from = span.end;
  }
  plain(from, text.length);
  return tokens;
}

/** Straight double quotes paired left to right; an unpaired last one is ordinary text. */
function quotedTokens(piece: string, tokens: SubstanceToken[]): void {
  const quotes: number[] = [];
  for (let i = 0; i < piece.length; i++) if (piece[i] === '"') quotes.push(i);
  let from = 0;
  for (let k = 0; k + 1 < quotes.length; k += 2) {
    const [opening, closing] = [quotes[k], quotes[k + 1]];
    if (opening === undefined || closing === undefined) break;
    wordTokens(piece.slice(from, opening), tokens);
    tokens.push(['q', flatBody(piece.slice(opening + 1, closing))]);
    from = closing + 1;
  }
  wordTokens(piece.slice(from), tokens);
}

const OPENERS = '([';
const CLOSERS = '.,;:!?)]';
const SENTENCE_ONLY = /^[.,;:!?]+$/;
const PLAIN_WORD = /^[\p{L}'-]+$/u;

function wordTokens(piece: string, tokens: SubstanceToken[]): void {
  for (const word of piece.split(/\s+/)) {
    if (!word) continue;
    const token = wordToken(word);
    if (token) tokens.push(token);
  }
}

/**
 * One word: brackets and sentence punctuation trimmed from its edges, then paired emphasis, then the edges again. A
 * plain word (letters, inner apostrophes and hyphens) is lower-cased; any other keeps its case. A word the passes empty
 * is dropped only when it was sentence punctuation, so `[]` stays.
 */
function wordToken(word: string): SubstanceToken | null {
  let a = 0;
  let b = word.length;
  const edges = (): void => {
    while (a < b && OPENERS.includes(word.charAt(a))) a++;
    while (b > a && CLOSERS.includes(word.charAt(b - 1))) b--;
  };
  edges();
  for (const mark of '*_') {
    let head = 0;
    while (a + head < b && word[a + head] === mark) head++;
    let tail = 0;
    while (b - tail > a && word[b - 1 - tail] === mark) tail++;
    const k = Math.min(head, tail);
    if (k > 0 && b - a > 2 * k) { a += k; b -= k; }
  }
  edges();
  const rest = word.slice(a, b);
  if (!rest) return SENTENCE_ONLY.test(word) ? null : ['w', word];
  const plainWord = PLAIN_WORD.test(rest) && /^\p{L}/u.test(rest) && /\p{L}$/u.test(rest);
  return ['w', plainWord ? rest.toLowerCase() : rest];
}
