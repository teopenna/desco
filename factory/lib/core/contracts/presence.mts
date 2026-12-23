// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { lookup } from '../values.mts';
import type { DeclKind, Reader } from './declarations.mts';
import { finding } from './findings.mts';
import type { ContractFinding } from './findings.mts';
import { completes, statesRequires } from './labels.mts';
import { jsDeclarations } from './javascript.mts';
import { braceDeclarations } from './csharp-java.mts';
import { goDeclarations } from './go.mts';
import { rubyDeclarations } from './ruby.mts';
import { pythonDeclarations } from './python.mts';
import { keywordDeclarations } from './keyword-languages.mts';
import type { KeywordLangId } from './keyword-languages.mts';

/** Splits a text into lines at each line feed, dropping a carriage return just before it. */
const linesOf = (text: string): string[] => text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));

/** A reader for one keyword language. */
const keywordReader = (lang: KeywordLangId): Reader => (lines) => keywordDeclarations(lines, lang);
const READERS: Record<string, Reader> = { js: jsDeclarations, csharp: (l) => braceDeclarations(l, 'csharp'), java: (l) => braceDeclarations(l, 'java'), python: pythonDeclarations, go: goDeclarations, ruby: rubyDeclarations, kotlin: keywordReader('kotlin'), scala: keywordReader('scala'), swift: keywordReader('swift'), rust: keywordReader('rust'), php: keywordReader('php'), c: keywordReader('c'), cpp: keywordReader('cpp') };
const MISSING: Record<string, string> = { js: 'has no /** */ doc block', csharp: 'has no /// doc comment', java: 'has no /** */ Javadoc', python: 'has no docstring', go: 'has no // doc comment', ruby: 'has no # comment above it', kotlin: 'has no /** */ KDoc', scala: 'has no /** */ Scaladoc', swift: 'has no /// doc comment', rust: 'has no /// doc comment', php: 'has no /** */ docblock', c: 'has no /** */ or /// doc comment', cpp: 'has no /** */ or /// doc comment' };
const BLOCK: Record<string, string> = { js: 'doc block', csharp: 'doc comment', java: 'Javadoc', python: 'docstring', go: 'doc comment', ruby: 'comment', kotlin: 'KDoc', scala: 'Scaladoc', swift: 'doc comment', rust: 'doc comment', php: 'docblock', c: 'doc comment', cpp: 'doc comment' };

/** A contracted declaration the diff declares anew, at its 1-based line. */
interface FreshDeclaration {
  kind: DeclKind;
  name: string;
  line: number;
}

/**
 * The presence findings, the count of checked declarations and the names of contracted functions the diff declares anew
 * (their declaration line is an added line), for one file's text, its added line numbers and its language's reader.
 */
export function presenceFindings(file: string, text: string, added: number[], reader: string): { findings: ContractFinding[]; checked: number; fresh: FreshDeclaration[] } {
  const lines = linesOf(text);
  // upTo[k]: how many added lines are numbered k or less, so a range test is two lookups however many lines were added.
  const upTo: number[] = Array.from({ length: lines.length + 2 }, () => 0);
  for (const n of added) if (n >= 1 && n <= lines.length) upTo[n] = (upTo[n] ?? 0) + 1;
  for (let k = 1; k < upTo.length; k += 1) upTo[k] = (upTo[k] ?? 0) + (upTo[k - 1] ?? 0);
  const touched = (from: number, to: number): boolean => (upTo[to + 1] ?? 0) - (upTo[from] ?? 0) > 0;
  const findings: ContractFinding[] = [];
  const fresh: FreshDeclaration[] = [];
  let checked = 0;
  // The reader is a Language row's contracts id, and every id has a reader.
  for (const d of lookup(READERS, reader)?.(lines) ?? []) {
    const block = d.doc;
    const from = Math.min(block && block.start < d.first ? block.start : d.first, d.top ?? d.first);
    const to = d.ownLineOnly ? Math.max(d.first, block && block.end < d.first ? block.end : d.first) : d.last;
    if (!touched(from, to)) continue;
    checked += 1;
    const text = block ? lines.slice(block.start, block.end + 1) : [];
    if (!block) findings.push(finding('contract-missing', file, d.first + 1, `${d.kind} ${d.name} ${MISSING[reader]}`));
    else if (!text.some(completes)) {
      findings.push(finding('contract-incomplete', file, d.first + 1, `${d.kind} ${d.name} has a ${BLOCK[reader]} with no Requires: or Ensures: line`));
    } else if (d.kind === 'function' && d.params && !text.some(statesRequires)) {
      // A parameter is an input the function must say it accepts: its range, size, whether it may be null.
      findings.push(finding('contract-no-requires', file, d.first + 1, `function ${d.name} takes parameters but its ${BLOCK[reader]} has no Requires: line`));
    } else if (d.name !== 'default' && touched(d.first, d.first)) fresh.push({ kind: d.kind, name: d.name, line: d.first + 1 });
  }
  return { findings, checked, fresh };
}
