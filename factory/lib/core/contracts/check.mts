// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { contractsMode } from '../config/index.mts';
import { parseDiff } from '../diff.mts';
import { matchesAny } from '../paths.mts';
import { languageOf } from '../languages.mts';
import { isPlain } from '../values.mts';
import { finding } from './findings.mts';
import type { ContractFinding, ContractResult } from './findings.mts';
import { configOf, contractSourcePaths, excludedGlobs } from './scope.mts';
import { presenceFindings } from './presence.mts';
import { tagFindings } from './labels.mts';

// The same extensions as the gate's PROSE_PATH (gate/scan.mts): a tag in prose is an example, not a claim.
const PROSE = /\.(?:md|markdown|rst|adoc)$/i;

/** Escapes a name for a RegExp: identifiers hold only word characters and `$`. */
const wordPattern = (name: string): RegExp => new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`);

/**
 * The function-contract gate check. Pure.
 * Requires: nothing; any JSON value is read. input.diff is the branch's unified diff, input.sources maps a path to its
 *   text at the gated commit (own string properties only), input.criteria is a Set of spec criterion ids (else tags are
 *   not judged), input.cfg is read as contractSourcePaths reads it.
 *   input.tests maps each test file the diff changes (contractTestPaths) to its text; without it, tests are not judged.
 * Ensures: returns { mode, findings, checked, skipped, unchecked }; with mode off, no finding and nothing read. unchecked maps
 *   each changed language with no contract reader (Go, Java and the rest) to its paths, which are never findings.
 * Ensures: findings come in diff
 *   order, then by line, a presence finding before a tag finding on one line; a path with no text is skipped, never a finding.
 * Ensures: with input.tests, a contracted function the diff declares anew whose name no given test text holds as a word
 *   is a contract-untested finding.
 */
export function contractFindings(input: unknown): ContractResult {
  const fields: Record<string, unknown> = isPlain(input) ? input : {};
  const cfg = configOf(fields.cfg);
  const mode = contractsMode(cfg);
  if (mode === 'off') return { mode, findings: [], checked: 0, skipped: [], unchecked: {} };
  const diff = typeof fields.diff === 'string' ? fields.diff : '';
  const sources: Record<string, unknown> = isPlain(fields.sources) ? fields.sources : {};
  const criteria: Set<unknown> | null = fields.criteria instanceof Set ? fields.criteria : null;
  const tests = isPlain(fields.tests) ? Object.values(fields.tests).filter((t): t is string => typeof t === 'string') : null;
  const presencePaths = contractSourcePaths(diff, cfg);
  const hasText = (p: string): boolean => Object.hasOwn(sources, p) && typeof sources[p] === 'string';
  const excluded = excludedGlobs(cfg);
  const findings: ContractFinding[] = [];
  let checked = 0;
  const unchecked: Record<string, string[]> = {};
  const seen = new Set<string>();
  for (const file of parseDiff(diff)) {
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    const own: ContractFinding[] = [];
    const row = languageOf(file.path);
    if (row && !row.contracts && file.added.length && !file.path.startsWith('"') && !matchesAny(file.path, excluded)) (unchecked[row.id] ??= []).push(file.path);
    // A presence path is always in a language with a reader, so row.contracts is set whenever the path is one.
    const source = hasText(file.path) ? sources[file.path] : undefined;
    if (row?.contracts && presencePaths.includes(file.path) && typeof source === 'string') {
      const presence = presenceFindings(file.path, source, file.added.map((a) => a.n), row.contracts);
      own.push(...presence.findings);
      checked += presence.checked;
      // A new contract with no test naming it is a promise nobody checks.
      if (tests) for (const f of presence.fresh) {
        if (!tests.some((t) => wordPattern(f.name).test(t))) own.push(finding('contract-untested', file.path, f.line, `${f.kind} ${f.name} is new and contracted, but no test file this diff changes names it`));
      }
    }
    const tagged = criteria && !file.path.startsWith('"') && !PROSE.test(file.path) && !matchesAny(file.path, excluded);
    if (tagged) own.push(...tagFindings(file.path, file.added, criteria));
    // Stable sort: presence findings were pushed first, so they stay ahead of a tag finding on the same line.
    findings.push(...own.sort((a, b) => a.line - b.line));
  }
  return { mode, findings, checked, skipped: presencePaths.filter((p) => !hasText(p)), unchecked };
}
