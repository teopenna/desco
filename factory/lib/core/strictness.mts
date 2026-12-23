// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
// Strict compiler settings: the gate check that a change in a language of LANGUAGES (JavaScript once a project turns on
// checkJs) is compiled or type-checked with the safety checks on (null tracking, overflow, unchecked
// indexes, warnings as errors), and that a configured check runs that checker. It reads the settings files as text, with no parser beyond comments and sections: a shape it does not
// know is unverified, never assumed strict.
import { LINE_BREAKERS } from './base.mts';
import type { CheckMode } from './config-types.mts';
import { DEFAULT_CONFIG } from './config/index.mts';
import { parseDiff } from './diff.mts';
import { languageOf, uncheckedLines } from './languages.mts';
import { matchesAny } from './paths.mts';
import { isOneOf, isPlain, own, stringList } from './values.mts';

/** A language the check has rules for. */
export type StrictLanguage = (typeof ORDER)[number];
/** The rule a strict-compiler finding names. */
export type StrictRule = 'strict-settings-missing' | 'strict-settings-off' | 'strict-settings-unverified' | 'strict-checker-not-run';

/** One strict-compiler finding: a gate finding at line 1 of a settings file, a source or the checks. */
export interface StrictFinding {
  kind: 'strict';
  rule: StrictRule;
  file: string;
  line: 1;
  detail: string;
  severity: 'block' | 'warn';
  blocking: boolean;
}

/** What strictnessFindings returns. `unchecked` maps a language id to the changed paths the check did not judge. */
export interface StrictnessResult {
  mode: CheckMode;
  findings: StrictFinding[];
  languages: StrictLanguage[];
  unchecked: Record<string, string[]>;
}

/** A build file rule: a test on the uncommented text of the build files, and what to do when it fails. */
type BuildRule = readonly [(text: string) => boolean, string];

const MODES: readonly CheckMode[] = ['off', 'flag', 'block'];
const TS_FILE = /\.(?:ts|tsx|mts|cts)$/;
const DECLARATION_FILE = /\.d\.[mc]?ts$/;
const PY_CONFIGS = ['pyproject.toml', 'mypy.ini', '.mypy.ini', 'setup.cfg', 'pyrightconfig.json'];
// The options each language needs on, in the order a finding names them.
const TS_OPTIONS = ['strict', 'noUncheckedIndexedAccess', 'noImplicitReturns', 'noFallthroughCasesInSwitch'];
// The checks `strict` turns on; setting one of them to false after it turns the most important part back off.
const TS_STRICT_FAMILY = ['strictNullChecks', 'noImplicitAny', 'strictFunctionTypes', 'strictBindCallApply', 'strictPropertyInitialization', 'noImplicitThis', 'useUnknownInCatchVariables', 'alwaysStrict', 'strictBuiltinIteratorReturn'];
const CS_PROPERTIES = [['Nullable', 'enable'], ['CheckForOverflowUnderflow', 'true'], ['TreatWarningsAsErrors', 'true']] as const;
// A check command that runs each language's checker. A `build` script is not enough for TypeScript: many bundlers skip types.
const TS_CHECKER = /(?<![\w-])(?:tsc|vue-tsc|tsgo|typecheck|type-check|check-types)(?![\w-])/;
const CHECKERS: Record<StrictLanguage, RegExp> = {
  typescript: TS_CHECKER,
  javascript: TS_CHECKER,
  csharp: /(?<![\w-])(?:dotnet\s+(?:build|test|msbuild)|msbuild)(?![\w-])/i,
  python: /(?<![\w-])(?:mypy|pyright|basedpyright)(?![\w-])/,
  java: /(?<![\w-])(?:mvnw?|gradlew?)(?:\.cmd|\.bat)?\b.*?(?<![\w-])(?:compile|test-compile|compileJava|verify|test|build|check|package|install|assemble)(?![\w-])/,
  go: /(?<![\w-])(?:go\s+vet|staticcheck|golangci-lint)(?![\w-])/,
  ruby: /(?<![\w-])(?:srb\s+(?:tc|typecheck)|steep\s+check)(?![\w-])/,
  kotlin: /(?<![\w-])(?:mvnw?|gradlew?)(?:\.cmd|\.bat)?\b.*?(?<![\w-])(?:compile|compileKotlin|verify|test|build|check|package|install|assemble)(?![\w-])/,
  scala: /(?<![\w-])(?:sbt|mill|mvnw?|gradlew?)\b.*?(?<![\w-])(?:compile|test|verify|build|check|package|assemble)(?![\w-])/,
  rust: /(?<![\w-])cargo\s+clippy\b[^&|;]*?(?:-D\s?warnings|--deny[= ]warnings)/,
  php: /(?<![\w-])(?:phpstan|psalm)(?![\w-])/,
  c: /(?<![\w-])(?:cmake\s+--build|make|ninja|meson\s+(?:compile|test)|gcc|clang|msbuild)(?![\w-])/,
  cpp: /(?<![\w-])(?:cmake\s+--build|make|ninja|meson\s+(?:compile|test)|g\+\+|clang\+\+|msbuild)(?![\w-])/,
  swift: /(?<![\w-])(?:swift\s+(?:build|test)|xcodebuild)(?![\w-])/,
};
// The order findings and the section name languages in.
const ORDER = ['typescript', 'javascript', 'csharp', 'python', 'java', 'go', 'ruby', 'kotlin', 'scala', 'rust', 'php', 'c', 'cpp', 'swift'] as const;
const KOTLIN_BUILDS = ['build.gradle', 'build.gradle.kts', 'pom.xml'];
const SCALA_BUILDS = ['build.sbt', 'build.sc', 'pom.xml', 'build.gradle', 'build.gradle.kts'];
const PHP_CONFIGS = ['phpstan.neon', 'phpstan.neon.dist', 'phpstan.dist.neon', 'psalm.xml', 'psalm.xml.dist'];
const C_BUILDS = ['CMakeLists.txt', 'Makefile', 'makefile', 'GNUmakefile', 'meson.build'];
// The languages whose settings are build files found at or above a changed file.
const BUILD_LANGUAGES = ['java', 'kotlin', 'scala', 'rust', 'php', 'c', 'cpp', 'swift'] as const;
type BuildLanguage = (typeof BUILD_LANGUAGES)[number];
// Each language's settings files at or above a changed file; Swift's Xcode settings are found wherever they are tracked.
const BUILDS: Record<BuildLanguage, string[]> = { java: ['pom.xml', 'build.gradle', 'build.gradle.kts'], kotlin: KOTLIN_BUILDS, scala: SCALA_BUILDS, rust: ['Cargo.toml'], php: PHP_CONFIGS, c: C_BUILDS, cpp: C_BUILDS, swift: ['Package.swift'] };
const JAVA_BUILDS = ['pom.xml', 'build.gradle', 'build.gradle.kts'];
// C and C++: every warning on and warnings as errors, in GCC/Clang, MSVC, CMake or Meson spelling.
const C_RULES: BuildRule[] = [
  [(x) => (/-Wall(?![\w-])/.test(x) && /-Wextra(?![\w-])/.test(x)) || /\/W4(?![\w-])/.test(x) || /warning_level\s*=\s*['"]?(?:3|everything)/.test(x), 'turn on -Wall and -Wextra (or /W4, or warning_level=3 in Meson)'],
  [(x) => /-Werror(?![\w=-])/.test(x) || /\/WX(?![\w-])/.test(x) || /COMPILE_WARNING_AS_ERROR\s+ON\b/.test(x) || /werror\s*=\s*true\b/.test(x), 'treat warnings as errors (-Werror, /WX, COMPILE_WARNING_AS_ERROR ON, or werror=true)'],
];
const RUBY_CONFIGS = ['sorbet/config', 'Steepfile'];
const NAMES: Record<StrictLanguage, string> = { typescript: 'TypeScript', javascript: 'JavaScript', csharp: 'C#', python: 'Python', java: 'Java', go: 'Go', ruby: 'Ruby', kotlin: 'Kotlin', scala: 'Scala', rust: 'Rust', php: 'PHP', c: 'C', cpp: 'C++', swift: 'Swift' };
const CHECKER_NAMES: Record<StrictLanguage, string> = { typescript: 'tsc, vue-tsc, tsgo or a typecheck script', javascript: 'tsc or a typecheck script', csharp: 'dotnet build, dotnet test or msbuild', python: 'mypy or pyright', java: 'mvn or gradle compiling the code', go: 'go vet, staticcheck or golangci-lint', ruby: 'srb tc or steep check', kotlin: 'mvn or gradle compiling the code', scala: 'sbt, mill, mvn or gradle compiling the code', rust: 'cargo clippy with -D warnings', php: 'phpstan or psalm', c: 'cmake --build, make, ninja, meson or the compiler', cpp: 'cmake --build, make, ninja, meson or the compiler', swift: 'swift build, swift test or xcodebuild' };

/**
 * The project's strict-compiler mode.
 * Requires: nothing; any JSON value is read.
 * Ensures: returns cfg.strictCompiler when it is exactly 'off', 'flag' or 'block', and 'block' otherwise, so a typo never
 *   turns the check off.
 */
export function strictCompilerMode(cfg: unknown): CheckMode {
  const value = isPlain(cfg) ? cfg.strictCompiler : undefined;
  return isOneOf(MODES, value) ? value : 'block';
}

/**
 * What is wrong with the `strictCompiler` key, for job.mjs's start-up check.
 * Requires: nothing; any JSON value is read.
 * Ensures: returns [] for a missing key or one of the three modes, else one problem naming the value as JSON on one line.
 */
export function strictCompilerConfigProblems(cfg: unknown): string[] {
  const value = isPlain(cfg) ? cfg.strictCompiler : undefined;
  if (value === undefined || isOneOf(MODES, value)) return [];
  return [`strictCompiler must be one of: ${MODES.join(', ')} (it is ${JSON.stringify(value).replace(LINE_BREAKERS, ' ')}).`];
}

const configOf = (cfg: unknown): Record<string, unknown> => (isPlain(cfg) ? cfg : DEFAULT_CONFIG);
const dirOf = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
/** The directories from `dir` up to the root, nearest first; the root is ''. */
function ancestors(dir: string): string[] {
  const out = [dir];
  while (dir) {
    dir = dirOf(dir);
    out.push(dir);
  }
  return out;
}
const join = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);

/** The language of a source path, or null. */
function strictLanguageOf(path: string): StrictLanguage | null {
  if (TS_FILE.test(path) && !DECLARATION_FILE.test(path)) return 'typescript';
  if (path.endsWith('.cs')) return 'csharp';
  if (path.endsWith('.py') || path.endsWith('.pyi')) return 'python';
  if (/\.(?:js|mjs|cjs|jsx)$/.test(path)) return 'javascript';
  if (path.endsWith('.java')) return 'java';
  if (path.endsWith('.go')) return 'go';
  if (path.endsWith('.rb')) return 'ruby';
  if (/\.kts?$/.test(path) && !path.endsWith('.gradle.kts')) return 'kotlin';
  if (path.endsWith('.scala')) return 'scala';
  if (path.endsWith('.rs')) return 'rust';
  if (path.endsWith('.php')) return 'php';
  if (/\.[ch]$/.test(path)) return 'c';
  if (/\.(?:cpp|cc|cxx|hpp|hh|hxx)$/.test(path)) return 'cpp';
  if (path.endsWith('.swift')) return 'swift';
  return null;
}

/** The changed source paths the check judges, by language: files with an added line that no generated or ignored glob takes. */
function changedSources(diff: unknown, cfg: Record<string, unknown>, unchecked: Record<string, string[]> = {}): Record<StrictLanguage, string[]> {
  const slop = isPlain(cfg.slop) ? cfg.slop : {};
  const excluded = [...stringList(slop.generated), ...stringList(slop.ignorePaths)];
  const byLanguage: Record<StrictLanguage, string[]> = { typescript: [], javascript: [], csharp: [], python: [], java: [], go: [], ruby: [], kotlin: [], scala: [], rust: [], php: [], c: [], cpp: [], swift: [] };
  for (const file of parseDiff(typeof diff === 'string' ? diff : '')) {
    if (file.path.startsWith('"') || !file.added.length || matchesAny(file.path, excluded)) continue;
    const lang = strictLanguageOf(file.path);
    const row = lang ? null : languageOf(file.path);
    // A language with a compiler the check has no rule for is reported, never passed in silence.
    if (row && row.strict === false) {
      const paths = (unchecked[row.id] ??= []);
      if (!paths.includes(file.path)) paths.push(file.path);
    }
    if (!lang) continue;
    if (!byLanguage[lang].includes(file.path)) byLanguage[lang].push(file.path);
  }
  return byLanguage;
}

/**
 * The settings files the check reads for a diff, sorted.
 * Requires: nothing; any JSON value is read (tracked as a list of repository paths, others ignored).
 * Ensures: every tracked tsconfig*.json when a TypeScript or JavaScript source changed, and every jsconfig*.json for a
 *   JavaScript one; every tracked .csproj and Directory.Build.props in a changed C# file's directory or above; every
 *   tracked Python checker config there for a changed Python file; every pom.xml and build.gradle(.kts) there for a
 *   changed Java file; every sorbet/config and Steepfile there for a changed Ruby file, and the changed Ruby file itself;
 *   the build files (BUILDS) there for Kotlin, Scala, Rust, PHP, C, C++ and Swift, each changed PHP file, and every
 *   tracked .xcconfig and project.pbxproj when Swift changed.
 *   [] when the mode is off.
 */
export function strictSettingsPaths(diff: unknown, tracked: unknown, cfg: unknown): string[] {
  const config = configOf(cfg);
  if (strictCompilerMode(config) === 'off') return [];
  const files = stringList(tracked);
  const changed = changedSources(diff, config);
  const want = new Set<string>();
  const js = changed.javascript.length > 0;
  if (changed.typescript.length || js) for (const p of files) if (/^tsconfig.*\.json$/.test(baseOf(p)) || (js && /^jsconfig.*\.json$/.test(baseOf(p)))) want.add(p);
  const above = (paths: string[], pick: (base: string) => boolean): void => {
    for (const src of paths) for (const dir of ancestors(dirOf(src))) for (const p of files) if (dirOf(p) === dir && pick(baseOf(p))) want.add(p);
  };
  above(changed.csharp, (b) => b.endsWith('.csproj') || b === 'Directory.Build.props');
  above(changed.python, (b) => PY_CONFIGS.includes(b));
  for (const lang of BUILD_LANGUAGES) above(changed[lang], (b) => BUILDS[lang].includes(b));
  // PHP's strict_types is declared in each file.
  for (const src of changed.php) if (files.includes(src)) want.add(src);
  if (changed.swift.length) for (const p of files) if (p.endsWith('.xcconfig') || p.endsWith('.xcodeproj/project.pbxproj')) want.add(p);
  for (const src of changed.ruby) {
    if (files.includes(src)) want.add(src);
    for (const dir of ancestors(dirOf(src))) for (const name of RUBY_CONFIGS) if (files.includes(join(dir, name))) want.add(join(dir, name));
  }
  return [...want].sort();
}

/** JSON with comments and trailing commas (tsconfig's dialect) as a value, or undefined when it still does not parse. */
function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 1;
    } else out += c;
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
  } catch {
    return undefined;
  }
}

/** Resolves a tsconfig's extends to a tracked path, or null when it names a package or a file the repository does not hold. */
function extendsPath(from: string, target: unknown, has: (p: string) => boolean): string | null {
  if (typeof target !== 'string' || !target.startsWith('.')) return null;
  const parts: string[] = [];
  for (const piece of `${dirOf(from)}/${target}`.split('/')) {
    if (piece === '..') parts.pop();
    else if (piece && piece !== '.') parts.push(piece);
  }
  const path = parts.join('/');
  if (has(path)) return path;
  return has(`${path}.json`) ? `${path}.json` : null;
}

/** A tsconfig's options and the extends target the check could not read, or null. */
interface TsRead {
  options: Record<string, unknown>;
  unread: string | null;
}

/**
 * A tsconfig's options after its relative extends chain: `{ options, unread }`, unread naming an extends target the
 * check could not read (a package, a missing file or one that does not parse), whose options it then does not know.
 */
function tsOptions(path: string, files: Record<string, string>, seen = new Set<string>()): TsRead {
  const has = (p: string): boolean => typeof files[p] === 'string';
  if (seen.has(path) || seen.size > 8) return { options: {}, unread: path };
  seen.add(path);
  const text = files[path];
  // Every caller passes a path it found in files, so text is always there.
  const json = text === undefined ? undefined : parseJsonc(text);
  if (!isPlain(json)) return { options: {}, unread: path };
  const own = isPlain(json.compilerOptions) ? json.compilerOptions : {};
  const targets: unknown[] = Array.isArray(json.extends) ? json.extends : json.extends === undefined ? [] : [json.extends];
  let options: Record<string, unknown> = {};
  let unread: string | null = null;
  for (const t of targets) {
    const p = extendsPath(path, t, has);
    if (!p) {
      unread ??= String(t);
      continue;
    }
    const parent = tsOptions(p, files, seen);
    options = { ...options, ...parent.options };
    unread ??= parent.unread;
  }
  return { options: { ...options, ...own }, unread };
}

/** The nearest tsconfig.json at or above a source's directory, or null. */
const nearest = (src: string, has: (p: string) => boolean, name: string): string | null => ancestors(dirOf(src)).map((d) => join(d, name)).find(has) ?? null;

/** The value an MSBuild property last takes across texts read outer to inner, or null when none sets it. */
function msbuildValue(texts: string[], name: string): string | null {
  let value: string | null = null;
  const tag = new RegExp(`<${name}(?:\\s[^>]*)?>\\s*([^<]*?)\\s*</${name}>`, 'gi');
  for (const t of texts) {
    for (const m of t.matchAll(tag)) {
      // The group is not optional, so it is always there.
      const v = m[1];
      if (v !== undefined) value = v.toLowerCase();
    }
  }
  return value;
}

/** The sections of an INI or TOML text: section name to its `key = value` pairs, keys and values trimmed, quotes dropped. */
function sections(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let current = '';
  let section: Record<string, string> | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s[#;].*$/, '').trim();
    const head = line.match(/^\[([^\]]+)\]$/);
    if (head) {
      current = (head[1] ?? '').trim();
      // An own entry, defined: a header of `__proto__` or `constructor` must not reach a prototype (#538).
      section = own(out, current, () => ({}));
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0 && current && section) Object.defineProperty(section, line.slice(0, eq).trim(), { value: line.slice(eq + 1).trim().replace(/^["']|["']$/g, ''), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** 'strict', 'lax' or 'none' for one Python checker config file. */
function pythonStrictness(path: string, text: string): 'strict' | 'lax' | 'none' {
  const truthy = (v: string | undefined): boolean => /^(?:true|1|yes|on)$/i.test(v ?? '');
  if (baseOf(path) === 'pyrightconfig.json') {
    const json = parseJsonc(text);
    return isPlain(json) ? (json.typeCheckingMode === 'strict' ? 'strict' : 'lax') : 'none';
  }
  const s = sections(text);
  const mypy = s['tool.mypy'] ?? s.mypy;
  const pyright = s['tool.pyright'] ?? s['tool.basedpyright'];
  if (truthy(mypy?.strict) || pyright?.typeCheckingMode === 'strict') return 'strict';
  return mypy || pyright ? 'lax' : 'none';
}

const finding = (rule: StrictRule, file: string, detail: string, blocking: boolean): StrictFinding => ({ kind: 'strict', rule, file, line: 1, detail, severity: blocking ? 'block' : 'warn', blocking });

/**
 * The strict-compiler gate check. Pure.
 * Requires: nothing; any JSON value is read. input.diff is the branch's unified diff, input.files maps a settings path
 *   (strictSettingsPaths) to its text at the gated commit, input.checks lists the gate's checks as { name, cmd },
 *   input.cfg is read as strictSettingsPaths reads it.
 * Ensures: returns { mode, findings, languages, unchecked }; with mode off, no finding and nothing unchecked. unchecked maps
 *   each changed language the check has no rule for (a LANGUAGES row with strict false, such as Go or Java) to its paths. For each language a changed source uses:
 *   strict-settings-missing when no settings file governs a changed file, strict-settings-off naming each safety option
 *   that is not on, strict-checker-not-run when no check command runs that language's checker. A setting the check
 *   cannot read (a package it extends, a file that does not parse) is strict-settings-unverified, a warning only.
 *   Findings block under block and are warnings under flag; they come by language (TypeScript, JavaScript, C#, Python,
 *   Java, Ruby; Go has no settings), then by path; the checker findings come last. JavaScript is judged only under a
 *   tsconfig.json or jsconfig.json with checkJs on; otherwise its paths are in unchecked.javascript.
 */
export function strictnessFindings(input: unknown): StrictnessResult {
  const fields = isPlain(input) ? input : {};
  const cfg = configOf(fields.cfg);
  const mode = strictCompilerMode(cfg);
  if (mode === 'off') return { mode, findings: [], languages: [], unchecked: {} };
  const blocking = mode === 'block';
  const files: Record<string, string> = {};
  if (isPlain(fields.files)) for (const [p, t] of Object.entries(fields.files)) if (typeof t === 'string') files[p] = t;
  const has = (p: string): boolean => Object.hasOwn(files, p);
  // The text of a path found with has; '' is never read, since every caller checks first.
  const read = (p: string): string => files[p] ?? '';
  const commands = (Array.isArray(fields.checks) ? fields.checks : []).filter(isPlain).map((c) => (typeof c.cmd === 'string' ? c.cmd : typeof c.command === 'string' ? c.command : ''));
  const unchecked: Record<string, string[]> = {};
  const changed = changedSources(fields.diff, cfg, unchecked);
  const findings: StrictFinding[] = [];
  const add = (rule: StrictRule, file: string, detail: string, block = blocking): void => {
    if (!findings.some((f) => f.rule === rule && f.file === file)) findings.push(finding(rule, file, detail, block));
  };

  const tsFindings = (config: string, options: Record<string, unknown>, unread: string | null): void => {
    const off = [...TS_OPTIONS.filter((o) => options[o] !== true), ...TS_STRICT_FAMILY.filter((o) => options[o] === false)];
    if (off.length && unread) add('strict-settings-unverified', config, `extends ${unread}, which the gate cannot read; it does not set ${off.join(', ')} itself`, false);
    else if (off.length) add('strict-settings-off', config, `compilerOptions must set ${off.map((o) => `"${o}": true`).join(', ')}`);
  };
  for (const src of changed.typescript) {
    const config = nearest(src, has, 'tsconfig.json');
    if (!config) {
      add('strict-settings-missing', src, 'no tsconfig.json at or above this TypeScript file, so it compiles with strict checks off');
      continue;
    }
    const { options, unread } = tsOptions(config, files);
    tsFindings(config, options, unread);
  }

  // Plain JavaScript is checked only once the project type-checks it: a tsconfig.json or jsconfig.json with checkJs on.
  const judgedJs: string[] = [];
  for (const src of changed.javascript) {
    const config = ancestors(dirOf(src)).flatMap((d) => [join(d, 'tsconfig.json'), join(d, 'jsconfig.json')]).find(has) ?? null;
    const tsRead = config ? tsOptions(config, files) : null;
    if (!config || !tsRead || tsRead.options.checkJs !== true) {
      (unchecked.javascript ??= []).push(src);
      continue;
    }
    judgedJs.push(src);
    tsFindings(config, tsRead.options, tsRead.unread);
  }

  for (const src of changed.csharp) {
    const dirs = ancestors(dirOf(src));
    const projectDir = dirs.find((d) => Object.keys(files).some((p) => dirOf(p) === d && p.endsWith('.csproj')));
    if (projectDir === undefined) {
      add('strict-settings-missing', src, 'no .csproj at or above this C# file');
      continue;
    }
    const projects = Object.keys(files).filter((p) => dirOf(p) === projectDir && p.endsWith('.csproj')).sort();
    // Directory.Build.props applies outer to inner, then the project file itself.
    const props = ancestors(projectDir).reverse().map((d) => join(d, 'Directory.Build.props')).filter(has);
    for (const project of projects) {
      const texts = [...props, project].map(read);
      const off = CS_PROPERTIES.filter(([name, on]) => msbuildValue(texts, name) !== on);
      if (off.length) add('strict-settings-off', project, `set ${off.map(([n, v]) => `<${n}>${v}</${n}>`).join(', ')} in the project or a Directory.Build.props`);
    }
  }

  for (const src of changed.python) {
    const configs = ancestors(dirOf(src)).flatMap((d) => PY_CONFIGS.map((n) => join(d, n))).filter(has);
    const states = configs.map((p) => pythonStrictness(p, read(p)));
    if (states.includes('strict')) continue;
    const lax = configs.find((_, i) => states[i] === 'lax');
    if (lax) add('strict-settings-off', lax, 'turn on strict = true under [mypy] or [tool.mypy], or typeCheckingMode = "strict" for pyright');
    else add('strict-settings-missing', src, 'no mypy or pyright configuration at or above this Python file');
  }

  for (const src of changed.java) {
    const builds = ancestors(dirOf(src)).flatMap((d) => JAVA_BUILDS.map((n) => join(d, n))).filter(has);
    const first = builds[0];
    if (first === undefined) {
      add('strict-settings-missing', src, 'no pom.xml or build.gradle at or above this Java file');
      continue;
    }
    // A parent build may hold the flags for its modules, so any build file at or above counts.
    const text = builds.map((p) => read(p).replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '')).join('\n');
    const off: string[] = [];
    if (!/-Xlint(?::all)?(?![:\w-])/.test(text)) off.push('-Xlint:all');
    if (!/-Werror(?![\w-])/.test(text) && !/<failOnWarning>\s*true\s*<\/failOnWarning>/i.test(text)) off.push('-Werror');
    if (off.length) add('strict-settings-off', first, `add ${off.join(' and ')} to the compiler arguments (compilerArgs of maven-compiler-plugin, or options.compilerArgs in Gradle)`);
  }

  for (const src of changed.ruby) {
    const steep = ancestors(dirOf(src)).map((d) => join(d, 'Steepfile')).find(has);
    const sorbet = ancestors(dirOf(src)).map((d) => join(d, 'sorbet/config')).find(has);
    if (steep) {
      if (!/D::Ruby\.(?:strict|all_error)\b/.test(read(steep))) add('strict-settings-off', steep, 'call configure_code_diagnostics(D::Ruby.strict) in each target');
    } else if (sorbet) {
      if (!has(src)) add('strict-settings-unverified', src, 'the gate could not read this file, so its Sorbet sigil is unknown', false);
      else {
        const sigil = read(src).match(/^#\s*typed:\s*(\w+)/m)?.[1];
        if (sigil !== 'strict' && sigil !== 'strong') add('strict-settings-off', src, `start the file with # typed: strict (its sigil is ${sigil ? `typed: ${sigil}` : 'missing'})`);
      }
    } else add('strict-settings-missing', src, 'no sorbet/config or Steepfile at or above this Ruby file');
  }

  /** The texts of a language's build files at or above a source, nearest first, with XML and line comments removed. */
  const buildsAbove = (src: string, names: string[]): string[] => ancestors(dirOf(src)).flatMap((d) => names.map((n) => join(d, n))).filter(has);
  const uncommented = (p: string): string => read(p).replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*(?:\/\/|#).*$/gm, '');
  const judgeBuilds = (lang: BuildLanguage, missing: string, rules: BuildRule[], settingsOf = (src: string): string[] => buildsAbove(src, BUILDS[lang])): void => {
    for (const src of changed[lang]) {
      const paths = settingsOf(src);
      const first = paths[0];
      if (first === undefined) {
        add('strict-settings-missing', src, missing);
        continue;
      }
      const text = paths.map(uncommented).join('\n');
      const off = rules.filter(([test]) => !test(text)).map(([, need]) => need);
      if (off.length) add('strict-settings-off', first, off.join('; '));
    }
  };
  judgeBuilds('kotlin', 'no build.gradle or pom.xml at or above this Kotlin file', [[(x) => /allWarningsAsErrors\b[^\n]*\btrue\b|-Werror(?![\w-])/.test(x), 'set allWarningsAsErrors = true in the Kotlin compilerOptions (or pass -Werror)']]);
  judgeBuilds('scala', 'no build.sbt or other build file at or above this Scala file', [[(x) => /-Werror(?![\w-])|-Xfatal-warnings(?![\w-])/.test(x), 'add -Werror (or -Xfatal-warnings) to scalacOptions']]);
  judgeBuilds('rust', 'no Cargo.toml at or above this Rust file', [[(x) => /^\s*overflow-checks\s*=\s*true\b/m.test(x.split(/^\s*\[profile\.release\]\s*$/m)[1]?.split(/^\s*\[/m)[0] ?? ''), 'set overflow-checks = true under [profile.release], so release builds trap integer overflow as debug builds do']]);
  judgeBuilds('c', 'no CMakeLists.txt, Makefile or meson.build at or above this C file', C_RULES);
  judgeBuilds('cpp', 'no CMakeLists.txt, Makefile or meson.build at or above this C++ file', C_RULES);
  judgeBuilds('swift', 'no Package.swift at or above this Swift file, and no tracked .xcconfig or project.pbxproj', [
    [(x) => /-warnings-as-errors\b|treatAllWarnings\s*\(\s*as:\s*\.error|SWIFT_TREAT_WARNINGS_AS_ERRORS\s*=\s*YES/.test(x), 'treat warnings as errors (-warnings-as-errors in unsafeFlags, treatAllWarnings(as: .error), or SWIFT_TREAT_WARNINGS_AS_ERRORS = YES)'],
    [(x) => !/-Ounchecked\b/.test(x), 'remove -Ounchecked, which turns integer overflow checks off'],
  ], (src) => [...buildsAbove(src, BUILDS.swift), ...Object.keys(files).filter((p) => p.endsWith('.xcconfig') || p.endsWith('.xcodeproj/project.pbxproj')).sort()]);
  for (const src of changed.php) {
    if (!has(src)) add('strict-settings-unverified', src, 'the gate could not read this file, so whether it declares strict_types is unknown', false);
    else if (!/^\s*(?:<\?php\s+)?declare\s*\(\s*strict_types\s*=\s*1\s*\)/m.test(read(src))) add('strict-settings-off', src, 'declare(strict_types=1); after <?php, so scalar types are not silently converted');
  }
  judgeBuilds('php', 'no phpstan.neon or psalm.xml at or above this PHP file', [[(x) => /^\s*level:\s*(?:max|9|10)\b/m.test(x) || /errorLevel\s*=\s*["']1["']/.test(x), 'run PHPStan at level: max (or 9) or Psalm at errorLevel="1"']]);

  const languages = ORDER.filter((l) => (l === 'javascript' ? judgedJs : changed[l]).length);
  for (const lang of languages) {
    if (!commands.some((c) => CHECKERS[lang].test(c))) add('strict-checker-not-run', `checks (${NAMES[lang]})`, `no configured check runs the ${NAMES[lang]} checker (${CHECKER_NAMES[lang]})`);
  }
  return { mode, findings, languages, unchecked };
}

/**
 * The gate file's "## Compiler strictness" section.
 * Requires: nothing; any JSON value is read.
 * Ensures: returns '' unless result.mode is flag or block and result.languages or result.unchecked names a language; every
 *   line is one line. Each unchecked language gets a line saying its files were not checked.
 */
export function renderStrictness(result: unknown): string {
  if (!isPlain(result) || (result.mode !== 'flag' && result.mode !== 'block')) return '';
  const resultLanguages = stringList(result.languages);
  const languages = ORDER.filter((l) => resultLanguages.includes(l));
  const notes = isPlain(result.unchecked) ? result.unchecked : {};
  const js = stringList(notes.javascript);
  const unchecked = [
    ...(js.length ? [`Not checked, JavaScript is not type-checked: ${js.join(', ')}. Set "checkJs": true and "strict": true in a jsconfig.json or tsconfig.json, and run tsc in a check.`] : []),
    ...uncheckedLines({ ...notes, javascript: [] }, 'no strict-compiler rule for this language yet'),
  ];
  if (!languages.length && !unchecked.length) return '';
  const oneLine = (s: string): string => s.replace(LINE_BREAKERS, ' ');
  const rows = (Array.isArray(result.findings) ? result.findings : []).filter(isPlain)
    .map((f) => oneLine(`- ${f.blocking === true ? 'BLOCKING' : 'warning'} \`${f.rule}\` in ${f.file}: ${f.detail}`));
  const lines = ['## Compiler strictness', ''];
  if (languages.length) lines.push(`Mode \`${result.mode}\`, for the ${languages.map((l) => NAMES[l]).join(', ')} files this diff changes.`, '', rows.length ? rows.join('\n') : 'Strict settings are on, and a check runs the checker.');
  if (unchecked.length) lines.push(...(languages.length ? [''] : []), ...unchecked.map(oneLine));
  return lines.join('\n');
}
