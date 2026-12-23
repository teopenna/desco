// Part of factory/lib/core.mts: the presets area (#576), whose public names presets/index.mts lists.
// The .NET preset: its root files, the projects its solutions list, its package evidence, and the config it gives.
// Callers import from core.mts, not from here.
import { globToRegExp } from '../paths.mts';
import { byCodeUnit } from '../values.mts';
import type { PresetConfig, StackFacts } from './types.mts';

// The .NET preset reads solution, project and MSBuild props files with these, at install time only (never on diff text,
// so they are not in SCAN_PATTERNS). The XML readers below each make one pass with indexOf, so none rescans its text.
export const DOTNET_ROOT_GLOBS = Object.freeze(['*.sln', '*.slnx', '*.slnf', '*.*proj']);
const DOTNET_ROOT_FILE = DOTNET_ROOT_GLOBS.map((glob) => globToRegExp(glob, { ignoreCase: true }));
const DOTNET_PROJECT_FILE = /\.(?:cs|fs)proj$/i;
const SLN_HEADER = 'Microsoft Visual Studio Solution File, Format Version';
const SLN_PROJECT = /^\s*Project\("[^"]*"\)\s*=\s*"[^"]*"\s*,\s*"([^"]*)"/;
type XmlAttribute = 'Include' | 'Path' | 'Sdk';
const XML_ATTRIBUTES: Readonly<Record<XmlAttribute, RegExp>> = Object.freeze({
  Include: /\sInclude\s*=\s*(?:"([^"]*)"|'([^']*)')/,
  Path: /\sPath\s*=\s*(?:"([^"]*)"|'([^']*)')/,
  Sdk: /\sSdk\s*=\s*(?:"([^"]*)"|'([^']*)')/,
});
const MTP_RUNNER = /"runner"\s*:\s*"Microsoft\.Testing\.Platform"/i;
const SAFE_TARGET = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;
const EF_CORE = 'microsoft.entityframeworkcore';
const DOTNET_TEST_IDS = new Set(['microsoft.net.test.sdk', 'mstest.sdk', 'xunit.v3', 'tunit', 'microsoft.testing.platform']);

/** `text` with every `<!--` up to and including the next `-->` removed, and an unclosed comment removed to the end. */
function withoutXmlComments(text: string): string {
  let out = '';
  let pos = 0;
  for (;;) {
    const start = text.indexOf('<!--', pos);
    if (start === -1) return out + text.slice(pos);
    out += text.slice(pos, start);
    const end = text.indexOf('-->', start + 4);
    if (end === -1) return out;
    pos = end + 3;
  }
}

/** The tags of every `element` in `text`: `<element` followed by white space, `/` or `>`, up to the next `>`. */
function xmlTags(text: string, element: string): string[] {
  const tags: string[] = [];
  const open = `<${element}`;
  let pos = 0;
  for (;;) {
    const start = text.indexOf(open, pos);
    if (start === -1) return tags;
    const after = text[start + open.length];
    if (after === undefined) return tags;
    if (after !== '/' && after !== '>' && !/\s/.test(after)) { pos = start + 1; continue; }
    const end = text.indexOf('>', start);
    if (end === -1) return tags;
    tags.push(text.slice(start, end + 1));
    pos = end + 1;
  }
}

/** The value of attribute `name` (a key of XML_ATTRIBUTES) in `tag`, or null. */
function xmlAttribute(tag: string, name: XmlAttribute): string | null {
  const m = XML_ATTRIBUTES[name].exec(tag);
  // One of the two alternatives always matches, so one group is always there.
  return m ? (m[1] ?? m[2] ?? null) : null;
}

/** A `;`-separated list (a package id list, an Sdk value), each part trimmed and lower-cased, empty parts dropped. */
const idList = (value: string | null): string[] => (value === null ? [] : value.split(';').map((part) => part.trim().toLowerCase()).filter(Boolean));

/** The package ids of every `element` (PackageReference, PackageVersion) in an MSBuild text, comments removed. */
function packageIds(text: string, element: string): string[] {
  return xmlTags(withoutXmlComments(text), element).flatMap((tag) => idList(xmlAttribute(tag, 'Include')));
}

/**
 * The root files of a .NET project, in default sort order of their names, each with its kind: `solution` (a .sln with
 * its header, a .slnx holding `<Solution`), `project` (a .csproj or .fsproj holding `<Project`) or `other`, which MSBuild
 * still counts when it looks for the one file in the folder.
 */
interface DotnetRootFile {
  name: string;
  kind: 'solution' | 'project' | 'other';
  text: string;
}

export function dotnetRoot(files: StackFacts['files']): DotnetRootFile[] {
  return Object.keys(files)
    .flatMap((name): [string, string][] => {
      const text = files[name];
      return !name.includes('/') && typeof text === 'string' && DOTNET_ROOT_FILE.some((re) => re.test(name)) ? [[name, text]] : [];
    })
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([name, text]) => {
      const lower = name.toLowerCase();
      let kind: DotnetRootFile['kind'] = 'other';
      if ((lower.endsWith('.sln') && text.includes(SLN_HEADER)) || (lower.endsWith('.slnx') && text.includes('<Solution'))) kind = 'solution';
      else if (DOTNET_PROJECT_FILE.test(name) && text.includes('<Project')) kind = 'project';
      return { name, kind, text };
    });
}

/** The .NET preset's follow: the .csproj and .fsproj paths every root solution lists, relative to the root. */
export function dotnetProjects({ files }: StackFacts): string[] {
  const paths: string[] = [];
  for (const { name, kind, text } of dotnetRoot(files)) {
    if (kind !== 'solution') continue;
    const listed = name.toLowerCase().endsWith('.sln')
      ? text.split(/\r?\n/).map((line) => SLN_PROJECT.exec(line)?.[1]).filter((p): p is string => p !== undefined)
      : xmlTags(withoutXmlComments(text), 'Project').map((tag) => xmlAttribute(tag, 'Path')).filter((p): p is string => p !== null);
    for (const candidate of listed) {
      let path = candidate.replaceAll(String.fromCharCode(92), '/');
      while (path.startsWith('./')) path = path.slice(2);
      if (DOTNET_PROJECT_FILE.test(path)) paths.push(path);
    }
  }
  return paths;
}

/** Whether a .NET project uses EF Core and has tests, from its project files and its MSBuild props files. */
function dotnetEvidence(files: StackFacts['files']): { ef: boolean; tests: boolean } {
  // The text of each project file, read once.
  const projects = Object.keys(files).flatMap((path) => {
    const text = files[path];
    return DOTNET_PROJECT_FILE.test(path) && typeof text === 'string' ? [text] : [];
  });
  const ids = projects.flatMap((text) => packageIds(text, 'PackageReference'));
  const buildProps = files['Directory.Build.props'];
  const packagesProps = files['Directory.Packages.props'];
  if (typeof buildProps === 'string') ids.push(...packageIds(buildProps, 'PackageReference'));
  if (typeof packagesProps === 'string') ids.push(...packageIds(packagesProps, 'PackageVersion'));
  const ef = ids.some((id) => id === EF_CORE || id.startsWith(`${EF_CORE}.`));
  const mstestSdk = (text: string): boolean => {
    const [first] = xmlTags(withoutXmlComments(text), 'Project');
    return first !== undefined && idList(xmlAttribute(first, 'Sdk')).some((part) => part.startsWith('mstest.sdk'));
  };
  const tests = ids.some((id) => DOTNET_TEST_IDS.has(id)) || projects.some(mstestSdk);
  return { ef, tests };
}

/**
 * The .NET config: the Migrations escalation when EF Core is used, then a restore setup and a test (or else build)
 * check acting on the target, the root's one solution or else its one project. A target that is the only root file is
 * left for the dotnet CLI to find; any other is named, only when its name is safe to put in a command.
 */
const DOTNET_REGRESSION_REPORTS = '.factory/regression-trx';
const DOTNET_TEST_PATHS = Object.freeze(['**/*Tests.cs', '**/*Test.cs', '**/*.Tests/**/*.cs', '**/*.Test/**/*.cs', '**/tests/**/*.cs', '**/test/**/*.cs']);

export function dotnetConfig({ files }: StackFacts): PresetConfig {
  const root = dotnetRoot(files);
  const solutions = root.filter((r) => r.kind === 'solution');
  const projects = root.filter((r) => r.kind === 'project');
  let target: DotnetRootFile | undefined;
  if (solutions.length === 1) [target] = solutions;
  else if (!solutions.length && projects.length === 1) [target] = projects;
  const { ef, tests } = dotnetEvidence(files);
  const out: PresetConfig = {};
  if (ef) out.approval = { escalatePaths: ['**/Migrations/**'] };
  if (!target) return out;
  const alone = root.length === 1;
  if (!alone && !SAFE_TARGET.test(target.name)) return out;
  const arg = alone ? '' : ` ${target.name}`;
  out.setup = [`dotnet restore${arg}`];
  // Microsoft.Testing.Platform's dotnet test takes a named solution or project only through --solution or --project.
  const globalJson = files['global.json'];
  const mtp = typeof globalJson === 'string' && MTP_RUNNER.test(globalJson);
  const testArg = mtp && !alone ? ` --${target.kind} ${target.name}` : arg;
  out.checks = [tests ? { name: 'test', cmd: `dotnet test${testArg}` } : { name: 'build', cmd: `dotnet build${arg}` }];
  // dotnet test takes no list of files, so the regression check runs the whole suite (#467), with VSTest's TRX logger
  // writing one report per test project. Microsoft.Testing.Platform needs an extension for TRX, so it gets none.
  if (tests && !mtp) out.regression = { cmd: `dotnet test${testArg} --logger trx --results-directory ${DOTNET_REGRESSION_REPORTS}`, paths: DOTNET_TEST_PATHS, results: DOTNET_REGRESSION_REPORTS };
  return out;
}
