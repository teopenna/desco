// Part of factory/lib/core.mts: the text area (#578), whose public names text/index.mts lists.
// The pull request description: its sections, the check of what is wrong with one, and the finish that colours its component diagram.
// Callers import from core.mts, not from here.
import { lintFlowchart, lintSequence } from './diagram-lines.mts';

// ---------------------------------------------------------------- pull request description

// Every pull request the factory opens reads the same way, in this order.
export const PR_SECTIONS = ['## Summary', '### What', '### Why', '### How', '## Component diagram', '## Sequence diagram', '## Tests'];

const DIAGRAM_CLASSES = {
  added: 'fill:#d1f5d9,stroke:#1a7f37,stroke-width:2px,color:#0b3d1a',
  changed: 'fill:#fff1c2,stroke:#9a6700,stroke-width:2px,color:#4d3300',
  unchanged: 'fill:#eaeef2,stroke:#8c959f,color:#24292f',
};
const DIAGRAM_LEGEND = '**Legend:** green = newly added, amber = changed, grey = not changed.';
// GitHub measures HTML labels before its font loads and clips them; SVG labels are measured as drawn.
const FLOWCHART_INIT = '%%{init: {"flowchart": {"htmlLabels": false}}}%%';

function sectionBody(text: string, heading: string): string {
  const start = text.indexOf(heading);
  if (start < 0) return '';
  const rest = text.slice(start + heading.length);
  const next = rest.search(/\n##+ /);
  return (next < 0 ? rest : rest.slice(0, next)).trim();
}

// The group always takes part in a match, so `?? ''` never applies.
const mermaidBlocks = (body: string): string[] => [...body.matchAll(/```mermaid\n([\s\S]*?)```/g)].map((m) => m[1] ?? '');

/** What is wrong with a pull request description, as a list the builder can fix. Empty means valid. */
export function validatePrDescription(text: unknown): string[] {
  const t = String(text || '').replace(/\r\n/g, '\n');
  const problems: string[] = [];
  let at = -1;
  for (const h of PR_SECTIONS) {
    const i = t.search(new RegExp(`^${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm'));
    if (i < 0) { problems.push(`Missing the "${h}" heading.`); continue; }
    if (i < at) problems.push(`"${h}" is out of order. The order is: ${PR_SECTIONS.join(', ')}.`);
    at = Math.max(at, i);
  }
  if (problems.length) return problems;
  for (const h of ['### What', '### Why', '### How', '## Tests']) {
    if (sectionBody(t, h).replace(/[^A-Za-z]/g, '').length < 20) problems.push(`"${h}" is empty. Write it in plain words.`);
  }
  const comp = mermaidBlocks(sectionBody(t, '## Component diagram'))[0];
  if (!comp) problems.push('"## Component diagram" needs a mermaid code block.');
  else {
    const flowchart = /^\s*(flowchart|graph)\b/m.test(comp);
    if (!flowchart) problems.push('The component diagram must be a mermaid flowchart.');
    if (!/:::(added|changed)\b/.test(comp)) problems.push('The component diagram marks nothing as added or changed. Tag each component with :::added, :::changed or :::unchanged.');
    if (!/:::unchanged\b/.test(comp)) problems.push('The component diagram shows no unchanged component. Include the existing parts the change connects to, tagged :::unchanged, so a reader sees where it fits.');
    if (flowchart) problems.push(...lintFlowchart(comp));
  }
  const seq = mermaidBlocks(sectionBody(t, '## Sequence diagram'))[0];
  if (!seq) problems.push('"## Sequence diagram" needs a mermaid code block.');
  else if (!/^\s*sequenceDiagram\b/m.test(seq)) problems.push('The sequence diagram must be a mermaid sequenceDiagram.');
  else problems.push(...lintSequence(seq));
  return problems;
}

/**
 * Gives every component diagram the same colours and legend, whatever the builder wrote,
 * and puts FLOWCHART_INIT on top of every flowchart that has no config of its own.
 */
export function finishPrDescription(text: unknown): string {
  return withFlowchartInit(colourComponentDiagram(String(text || '').replace(/\r\n/g, '\n').trim()));
}

function colourComponentDiagram(t: string): string {
  const start = t.indexOf('## Component diagram');
  const end = t.indexOf('## Sequence diagram');
  if (start < 0 || end < start) return t;
  const section = t.slice(start, end)
    .replace(/```mermaid\n([\s\S]*?)```/, (_: string, body: string) => {
      const kept = body.split('\n').filter((l) => !/^\s*classDef\s+(added|changed|unchanged)\b/.test(l)).join('\n').trimEnd();
      const defs = Object.entries(DIAGRAM_CLASSES).map(([k, v]) => `  classDef ${k} ${v}`).join('\n');
      return `\`\`\`mermaid\n${kept}\n${defs}\n\`\`\`\n\n${DIAGRAM_LEGEND}`;
    })
    .replace(new RegExp(`(\\n\\n${DIAGRAM_LEGEND.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})+`, 'g'), `\n\n${DIAGRAM_LEGEND}`);
  return `${t.slice(0, start)}${section.trimEnd()}\n\n${t.slice(end)}`;
}

// A block's kind is its first line that is not blank or a %% line, so frontmatter (---) is never taken for a flowchart.
// A builder's own %%{init wins over ours: mermaid takes one config.
const withFlowchartInit = (text: string): string => text.replace(/```mermaid\n([\s\S]*?)```/g, (block: string, body: string) => {
  const lines = body.split('\n');
  const trimmed = lines.map((l) => l.trim());
  const kind = trimmed.find((l) => l && !l.startsWith('%%')) ?? '';
  if (!/^(flowchart|graph)\b/.test(kind)) return block;
  if (!trimmed.includes(FLOWCHART_INIT) && trimmed.some((l) => l.startsWith('%%{init'))) return block;
  return `\`\`\`mermaid\n${[FLOWCHART_INIT, ...lines.filter((_, i) => trimmed[i] !== FLOWCHART_INIT)].join('\n')}\`\`\``;
});
