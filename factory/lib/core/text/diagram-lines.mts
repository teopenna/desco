// Part of factory/lib/core.mts: the text area (#578), whose public names text/index.mts lists.
// The line-by-line mermaid rules a pull request's diagrams and a document's mermaid blocks share: sequence diagram messages and the flowchart `end` node.
// Callers import from core.mts, not from here.

// Longest first, so the first one found at a position is the longest arrow there.
const SEQUENCE_ARROWS = ['<<-->>', '<<->>', '-->>', '->>', '-->', '--x', '--)', '->', '-x', '-)'];
const SEQUENCE_KEYWORDS = new Set('participant actor Note note loop alt else opt par and end rect critical option break box activate deactivate autonumber create destroy title link links'.split(' '));
// Mermaid 11's sequence lexer reads these as keywords wherever a participant name starts, in any case.
const KEYWORD_NAME = /^(?:participant|actor|create|destroy|box|loop|rect|opt|alt|else|par_over|par|and|critical|option|break|end|left of|right of|links|link|properties|details|over|note|activate|deactivate|autonumber|off|sequenceDiagram)\b|^title(?:\s|$)/i;
const ENTITY = /#\w+;/g; // the form mermaid's encodeEntities protects; use only with replace or matchAll
const SEMICOLON_FIX = 'mermaid reads ";" as the end of a statement, so the rest of the line breaks the diagram. Write a comma instead, or #59; where a semicolon is really meant.';
const HASH_FIX = 'mermaid reads "#" as the start of a comment and drops the rest of the text. Write #35; for a "#", and end an entity code with ";" as in #59;.';

/** The participant names on either side of the first arrow in a message's head, or null when it has none. */
function sequenceEnds(head: string): [string, string] | null {
  for (let i = 0; i < head.length; i++) {
    const arrow = SEQUENCE_ARROWS.find((a) => head.startsWith(a, i));
    if (!arrow) continue;
    const end = i + arrow.length + (/[+-]/.test(head.charAt(i + arrow.length)) ? 1 : 0);
    return [head.slice(0, i).trim(), head.slice(end).trim()];
  }
  return null;
}

/** How mermaid misreads a participant name in a message, or null when it reads it as a name. */
function misreadName(name: string): string | null {
  const part = ['--', '<', '>', ';'].find((s) => name.includes(s)) ?? (name.endsWith('-') ? '-' : null);
  if (part === ';') return '";" as the end of a statement';
  if (part) return `"${part}" as part of an arrow`;
  const keyword = name.match(KEYWORD_NAME);
  return keyword ? `"${keyword[0].trimEnd()}" as a keyword` : null;
}

/**
 * The parse errors GitHub's mermaid renderer is known to hit in a sequence diagram, one message each.
 * Lines count from the first line inside the fence, as GitHub's "Parse error on line N" does. A line it cannot read passes.
 * The rules are read from mermaid 11.17.2's lexer; "Known gaps" in factory/DESIGN.md lists what they miss and over-report.
 */
export function lintSequence(body: string, at: (n: number) => string = (n) => `Sequence diagram, line ${n}: `): string[] {
  const problems: string[] = [];
  for (const [i, raw] of body.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('%%')) continue;
    const prefix = at(i + 1);
    const colon = line.indexOf(':');
    const first = line.split(/\s/, 1)[0] ?? '';
    const head = colon < 0 ? '' : line.slice(0, colon);
    const mayBeMessage = colon >= 0 && !SEQUENCE_KEYWORDS.has(first);
    const ends = mayBeMessage ? sequenceEnds(head) : null;
    if (ends) {
      for (const name of ends) {
        const reads = misreadName(name);
        if (!reads) continue;
        const id = name.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('') || 'Participant';
        const safeId = KEYWORD_NAME.test(id) ? `${id}Participant` : id;
        problems.push(`${prefix}"${name}" is a participant name in a message, and mermaid reads ${reads}. Declare it once as "participant ${safeId} as ${name}" and use ${safeId} in messages.`);
      }
    } else if (mayBeMessage && head.includes('>')) {
      problems.push(`${prefix}"${head.trim()}" has no arrow mermaid knows. Use one of ->>, -->>, ->, -->.`);
    }
    // Only a message's text is read for ";": a ";" in its names is reported above.
    if ((ends ? line.slice(colon + 1) : line).replace(ENTITY, '').includes(';')) problems.push(prefix + SEMICOLON_FIX);
    const text = ends || (colon >= 0 && first.toLowerCase() === 'note') ? line.slice(colon + 1) : '';
    if (text.replace(ENTITY, '').includes('#')) problems.push(prefix + HASH_FIX);
  }
  return problems;
}

// A lowercase end as a flowchart node id: at the start of a line, or right after an arrow.
const FLOW_END_START = /^end(?=\s*(?:[-[({>&@]|:::|==|~~~))/;
const FLOW_END_AFTER = /(?:-->|---|===|==>|\.->|-\.+-|--[ox]|~~~)\s*(?:\|[^|]*\|\s*)?end(?!\w)/;

/** The flowchart lines mermaid 11 cannot parse that a line-by-line reading can find, one message each. */
export function lintFlowchart(body: string, at: (n: number) => string = (n) => `Component diagram, line ${n}: `): string[] {
  const problems: string[] = [];
  for (const [i, raw] of body.split('\n').entries()) {
    const line = raw.trim();
    if (line.startsWith('%%') || line === 'end') continue;
    if (FLOW_END_START.test(line) || FLOW_END_AFTER.test(line)) {
      problems.push(`${at(i + 1)}"end" is a node id, and mermaid reads a lowercase end as the close of a subgraph. Rename the node, or write its id as End.`);
    }
  }
  return problems;
}
