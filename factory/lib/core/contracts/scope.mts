// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG, contractsMode } from '../config/index.mts';
import { parseDiff } from '../diff.mts';
import { matchesAny } from '../paths.mts';
import { languageOf, languageTestGlobs } from '../languages.mts';
import { dig, isPlain, stringList } from '../values.mts';

/** The globs that take a path out of both checks: test files, generated files and ignored paths. */
export function excludedGlobs(cfg: unknown): string[] {
  const slop = dig(cfg, 'slop');
  return [...stringList(dig(slop, 'testPaths')), ...languageTestGlobs(), ...stringList(dig(slop, 'generated')), ...stringList(dig(slop, 'ignorePaths'))];
}

/** A config the checks can read: anything but a plain object reads as DEFAULT_CONFIG. */
export const configOf = (cfg: unknown): unknown => (isPlain(cfg) ? cfg : DEFAULT_CONFIG);

/**
 * The paths whose exported declarations the presence check reads, in diff order.
 * Requires: nothing; any JSON value is read (a non-string diff reads as empty, cfg as configOf reads it).
 * Ensures: each file of the diff with an added line, once, in a language the contract check reads (JavaScript, TypeScript
 *   but not a type declaration file, C#, Python, Java, Kotlin, Scala, Go, Rust, Ruby, PHP, C, C++, Swift), that git did not quote and that matches no test, generated or ignored
 *   glob; [] when the mode is off.
 */
export function contractSourcePaths(diff: unknown, cfg: unknown): string[] {
  const config = configOf(cfg);
  if (contractsMode(config) === 'off') return [];
  const excluded = excludedGlobs(config);
  const paths: string[] = [];
  for (const file of parseDiff(typeof diff === 'string' ? diff : '')) {
    const p = file.path;
    if (paths.includes(p) || p.startsWith('"') || !file.added.length) continue;
    if (!languageOf(p)?.contracts) continue;
    if (!matchesAny(p, excluded)) paths.push(p);
  }
  return paths;
}

/**
 * The test files the untested check reads, in diff order.
 * Requires: nothing; any JSON value is read, as contractSourcePaths reads it.
 * Ensures: each file of the diff with an added line, once, that git did not quote and that matches a slop.testPaths glob or a
 *   language's own test-file glob (languageTestGlobs); [] when the mode is off.
 */
export function contractTestPaths(diff: unknown, cfg: unknown): string[] {
  const config = configOf(cfg);
  if (contractsMode(config) === 'off') return [];
  const globs = [...stringList(dig(config, 'slop', 'testPaths')), ...languageTestGlobs()];
  const paths: string[] = [];
  for (const file of parseDiff(typeof diff === 'string' ? diff : '')) {
    if (paths.includes(file.path) || file.path.startsWith('"') || !file.added.length) continue;
    if (matchesAny(file.path, globs)) paths.push(file.path);
  }
  return paths;
}
