// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { LINE_BREAKERS } from '../base.mts';
import { uncheckedLines } from '../languages.mts';
import { isPlain, isWhole, stringList } from '../values.mts';

/**
 * The gate file's "## Function contracts" section.
 * Requires: nothing; any JSON value is read.
 * Ensures: returns '' unless result.mode is public or all; every rendered line is one line, with no trailing newline.
 */
export function renderContracts(result: unknown): string {
  if (!isPlain(result) || (result.mode !== 'public' && result.mode !== 'all')) return '';
  const oneLine = (s: string): string => s.replace(LINE_BREAKERS, ' ');
  const checked = isWhole(result.checked) && result.checked >= 0 ? result.checked : 0;
  const rows = (Array.isArray(result.findings) ? result.findings : []).filter(isPlain)
    .map((f) => oneLine(`- ${f.blocking === true ? 'BLOCKING' : 'warning'} \`${f.rule}\` in ${f.file}:${f.line}: ${f.detail}`));
  const skipped = stringList(result.skipped);
  const lines = ['## Function contracts', '', `Mode \`${result.mode}\`: ${checked} public declaration${checked === 1 ? '' : 's'} checked in changed JavaScript, TypeScript, C#, Python, Java, Kotlin, Scala, Go, Rust, Ruby, PHP, C, C++ and Swift files.`, ''];
  lines.push(rows.length ? rows.join('\n') : 'No findings.');
  if (skipped.length) lines.push('', oneLine(`Not read, so not checked: ${skipped.join(', ')}`));
  const unchecked = uncheckedLines(result.unchecked, 'no contract rule for this language yet');
  if (unchecked.length) lines.push('', ...unchecked.map(oneLine));
  return lines.join('\n');
}
