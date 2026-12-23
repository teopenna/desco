// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// The languages the gate's contract and strict-compiler checks know, as data: a row per language. A changed source file
// in a language with no rule for a check is reported as not checked, never passed in silence.

/** One language the gate knows: see LANGUAGES for what each field means. */
export interface Language {
  id: string;
  name: string;
  extensions: string[];
  exclude: string[];
  contracts: string | null;
  strict: boolean | null;
  testFiles: string[];
}

const isRecord = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);

/**
 * One row per language. `extensions` pick its source files and `exclude` takes some back out (type declarations).
 * `contracts` names the reader the contract presence check uses for it, or null; `strict` is true when the
 * strict-compiler check has rules for it, false when the language has a compiler or checker the check has no rule for yet
 * (reported as not checked), and null when it has none to hold strict (plain JavaScript). `testFiles` are globs of its test files beyond slop.testPaths.
 */
export const LANGUAGES: Language[] = [
  { id: 'javascript', name: 'JavaScript', extensions: ['.js', '.mjs', '.cjs', '.jsx'], exclude: [], contracts: 'js', strict: true, testFiles: [] },
  { id: 'typescript', name: 'TypeScript', extensions: ['.ts', '.mts', '.cts', '.tsx'], exclude: ['.d.ts', '.d.mts', '.d.cts'], contracts: 'js', strict: true, testFiles: [] },
  { id: 'csharp', name: 'C#', extensions: ['.cs'], exclude: [], contracts: 'csharp', strict: true, testFiles: ['**/*Tests.cs', '**/*Test.cs', '**/*.Tests/**', '**/*.Test/**'] },
  { id: 'python', name: 'Python', extensions: ['.py'], exclude: [], contracts: 'python', strict: true, testFiles: ['**/*_test.py', '**/conftest.py'] },
  { id: 'java', name: 'Java', extensions: ['.java'], exclude: [], contracts: 'java', strict: true, testFiles: ['**/src/test/**', '**/*Test.java', '**/*Tests.java'] },
  { id: 'kotlin', name: 'Kotlin', extensions: ['.kt', '.kts'], exclude: ['.gradle.kts'], contracts: 'kotlin', strict: true, testFiles: ['**/src/test/**', '**/*Test.kt'] },
  { id: 'go', name: 'Go', extensions: ['.go'], exclude: [], contracts: 'go', strict: true, testFiles: ['**/*_test.go'] },
  { id: 'rust', name: 'Rust', extensions: ['.rs'], exclude: [], contracts: 'rust', strict: true, testFiles: [] },
  { id: 'ruby', name: 'Ruby', extensions: ['.rb'], exclude: [], contracts: 'ruby', strict: true, testFiles: ['**/spec/**', '**/*_spec.rb', '**/*_test.rb'] },
  { id: 'php', name: 'PHP', extensions: ['.php'], exclude: [], contracts: 'php', strict: true, testFiles: ['**/*Test.php'] },
  { id: 'swift', name: 'Swift', extensions: ['.swift'], exclude: [], contracts: 'swift', strict: true, testFiles: ['**/*Tests.swift', '**/Tests/**'] },
  { id: 'c', name: 'C', extensions: ['.c', '.h'], exclude: [], contracts: 'c', strict: true, testFiles: ['**/*_test.c', '**/test_*.c'] },
  { id: 'cpp', name: 'C++', extensions: ['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx'], exclude: [], contracts: 'cpp', strict: true, testFiles: ['**/*_test.cc', '**/*_test.cpp', '**/*_unittest.cc', '**/test_*.cpp'] },
  { id: 'scala', name: 'Scala', extensions: ['.scala'], exclude: [], contracts: 'scala', strict: true, testFiles: ['**/src/test/**', '**/*Spec.scala', '**/*Test.scala'] },
  // Known languages with no rule yet: a changed file is listed in the gate file as not checked.
  { id: 'dart', name: 'Dart', extensions: ['.dart'], exclude: [], contracts: null, strict: false, testFiles: ['**/*_test.dart'] },
  { id: 'elixir', name: 'Elixir', extensions: ['.ex', '.exs'], exclude: [], contracts: null, strict: false, testFiles: ['**/*_test.exs'] },
  { id: 'erlang', name: 'Erlang', extensions: ['.erl', '.hrl'], exclude: [], contracts: null, strict: false, testFiles: ['**/*_SUITE.erl', '**/*_tests.erl'] },
  { id: 'haskell', name: 'Haskell', extensions: ['.hs'], exclude: [], contracts: null, strict: false, testFiles: [] },
  { id: 'fsharp', name: 'F#', extensions: ['.fs', '.fsi', '.fsx'], exclude: [], contracts: null, strict: false, testFiles: ['**/*Tests.fs'] },
  { id: 'ocaml', name: 'OCaml', extensions: ['.ml', '.mli'], exclude: [], contracts: null, strict: false, testFiles: [] },
  { id: 'clojure', name: 'Clojure', extensions: ['.clj', '.cljs', '.cljc'], exclude: [], contracts: null, strict: false, testFiles: ['**/*_test.clj'] },
  { id: 'groovy', name: 'Groovy', extensions: ['.groovy'], exclude: [], contracts: null, strict: false, testFiles: ['**/*Spec.groovy', '**/*Test.groovy'] },
  { id: 'vb', name: 'Visual Basic', extensions: ['.vb'], exclude: [], contracts: null, strict: false, testFiles: ['**/*Tests.vb'] },
  { id: 'objc', name: 'Objective-C', extensions: ['.m', '.mm'], exclude: [], contracts: null, strict: false, testFiles: ['**/*Tests.m'] },
  { id: 'lua', name: 'Lua', extensions: ['.lua'], exclude: [], contracts: null, strict: false, testFiles: ['**/*_spec.lua'] },
  { id: 'perl', name: 'Perl', extensions: ['.pl', '.pm'], exclude: [], contracts: null, strict: false, testFiles: ['**/*.t'] },
  { id: 'r', name: 'R', extensions: ['.r', '.R'], exclude: [], contracts: null, strict: false, testFiles: ['**/test-*.R', '**/test_*.R'] },
  { id: 'julia', name: 'Julia', extensions: ['.jl'], exclude: [], contracts: null, strict: false, testFiles: [] },
  { id: 'zig', name: 'Zig', extensions: ['.zig'], exclude: [], contracts: null, strict: false, testFiles: [] },
  { id: 'shell', name: 'Shell', extensions: ['.sh', '.bash'], exclude: [], contracts: null, strict: false, testFiles: ['**/*.bats'] },
];

const BY_ID = new Map(LANGUAGES.map((l) => [l.id, l]));

/**
 * The language row of a path, or null.
 * Requires: nothing; any JSON value is read.
 * Ensures: the first row one of whose extensions ends the path and none of whose exclusions does; null for a non-string,
 *   a path git quotes, or an extension no row knows.
 */
export function languageOf(path: unknown): Language | null {
  if (typeof path !== 'string' || path.startsWith('"')) return null;
  return LANGUAGES.find((l) => l.extensions.some((e) => path.endsWith(e)) && !l.exclude.some((e) => path.endsWith(e))) ?? null;
}

/**
 * The display name of a language id.
 * Requires: nothing; any JSON value is read.
 * Ensures: the row's name, or the value as a string when no row has that id.
 */
export const languageName = (id: unknown): string => (typeof id === 'string' ? BY_ID.get(id)?.name : undefined) ?? String(id);

/**
 * Every language's extra test-file globs, for checks that pick test files.
 * Requires: nothing.
 * Ensures: a new array each call, rows in table order.
 */
export const languageTestGlobs = (): string[] => LANGUAGES.flatMap((l) => l.testFiles);

/**
 * The "not checked" lines of a gate section, one per language, in table order.
 * Requires: nothing; any JSON value is read (unchecked as a map of language id to paths, reason as a string).
 * Ensures: one line per language id of LANGUAGES with at least one string path, naming the language, the reason and the paths.
 */
export function uncheckedLines(unchecked: unknown, reason: unknown): string[] {
  if (!isRecord(unchecked)) return [];
  return LANGUAGES.flatMap((l) => {
    const listed = Object.hasOwn(unchecked, l.id) ? unchecked[l.id] : undefined;
    if (!Array.isArray(listed)) return [];
    const paths = listed.filter((p): p is string => typeof p === 'string');
    return paths.length ? [`Not checked, ${String(reason)}: ${l.name} (${paths.join(', ')}).`] : [];
  });
}
