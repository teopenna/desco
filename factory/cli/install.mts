#!/usr/bin/env node
// Installs the factory into another project.
//   node install.mjs <path-to-your-project> [--no-labels] [--no-hook] [--no-skills]
// Sets the project up for both Claude Code and GitHub Copilot.
// Safe to run again to upgrade: it never overwrites your factory.config.json or LESSONS.md.
import { execFileSync } from 'node:child_process';
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONFIG,
  applyPreset,
  describePreset,
  presetNextStep,
  stackPreset,
  stackReads,
} from '../lib/core.mts';
import { dig, isObject, isPlain } from '../lib/core/values.mts';
import type { StackPresetResult } from '../lib/core/presets/index.mts';

/** What readStackFacts read: StackFacts for core's stackPreset, which this file still adds to. */
interface ReadFacts {
  files: Record<string, string>;
  dirs: string[];
}

// The factory repository's root: this file is factory/cli/install.mts, started by the launcher install.mjs at the root.
const src = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const target = resolve(args.find((a) => !a.startsWith('--')) || '');
const flags = new Set(args.filter((a) => a.startsWith('--')));

if (!args.find((a) => !a.startsWith('--'))) { console.error('Usage: node install.mjs <path-to-your-project> [--no-labels] [--no-hook] [--no-skills]'); process.exit(1); }
if (!existsSync(join(target, '.git'))) { console.error(`${target} is not the root of a git repository.`); process.exit(1); }
if (target === src) { console.error('That is the factory repository itself.'); process.exit(1); }

const done: string[] = [];
const copy = (rel: string): void => { cpSync(join(src, rel), join(target, rel), { recursive: true }); done.push(rel); };

copy('.claude/skills/factory');
// The factory's own rules skill goes with it, whatever --no-skills says: that flag governs third-party skills only.
copy('.claude/skills/function-contracts');
mkdirSync(join(target, '.claude/agents'), { recursive: true });
for (const f of readdirSync(join(src, '.claude/agents')).filter((n) => n.startsWith('factory-'))) copy(`.claude/agents/${f}`);
mkdirSync(join(target, '.github/agents'), { recursive: true });
for (const f of readdirSync(join(src, '.github/agents')).filter((n) => n.startsWith('factory-'))) copy(`.github/agents/${f}`);
for (const rel of ['factory/bin', 'factory/cli', 'factory/lib', 'factory/dashboard', 'factory/docker', 'factory/ci', 'factory/REVIEW_CONTRACT.md', 'factory/DESIGN.md']) copy(rel);

/**
 * Removes from the target the untyped copy of each module that now ships typed (#515): copying never deletes, so an
 * upgraded project would keep `x.mjs` beside the new `x.mts`, and nothing would say which one is live. Only a file
 * whose `.mts` twin is in the source folder is removed. Returns the paths removed, relative to the target.
 */
function removeUntypedTwins(rel: string): string[] {
  const removed: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(src, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith('.mts')) {
        const twin = path.replace(/\.mts$/, '.mjs');
        if (!existsSync(join(src, twin)) && existsSync(join(target, twin))) { rmSync(join(target, twin)); removed.push(twin); }
      }
    }
  };
  walk(rel);
  return removed;
}
const untyped = ['factory/bin', 'factory/cli', 'factory/lib', 'factory/dashboard'].flatMap(removeUntypedTwins);
for (const p of untyped) done.push(`${p} (removed: it is now ${p.replace(/\.mjs$/, '.mts')})`);

/** Each factory module that became a folder of smaller modules (#574, #576, #578), and the folder's entry file that replaces it. */
const SPLIT_MODULES: [string, string][] = [
  ['factory/lib/core/spec-checks', 'factory/lib/core/spec/index.mts'],
  ['factory/lib/core/spend', 'factory/lib/core/spend/index.mts'],
  ['factory/lib/core/context', 'factory/lib/core/context/index.mts'],
  ['factory/lib/core/gate', 'factory/lib/core/gate/index.mts'],
  ['factory/lib/core/routing', 'factory/lib/core/routing/index.mts'],
  ['factory/lib/core/evals', 'factory/lib/core/evals/index.mts'],
  ['factory/lib/core/contracts', 'factory/lib/core/contracts/index.mts'],
  ['factory/lib/core/memory', 'factory/lib/core/memory/index.mts'],
  ['factory/lib/core/presets', 'factory/lib/core/presets/index.mts'],
  ['factory/lib/core/text', 'factory/lib/core/text/index.mts'],
  ['factory/lib/core/grill', 'factory/lib/core/grill/index.mts'],
  ['factory/lib/core/next', 'factory/lib/core/next/index.mts'],
  ['factory/lib/core/config', 'factory/lib/core/config/index.mts'],
  ['factory/lib/runner', 'factory/lib/runner/index.mts'],
];
/**
 * Removes from the target the single-file copy of each module that now ships as a folder: copying never deletes, so
 * an upgraded project would keep `spend.mts` (or `spend.mjs`, from before #515) beside the new `spend/`, as dead code
 * that still reads as the live module. A file is removed only when the source no longer has it and has its replacement.
 * Returns what was removed, each with the file that replaces it.
 */
function removeSplitModules(): [string, string][] {
  const removed: [string, string][] = [];
  for (const [stem, entry] of SPLIT_MODULES) {
    if (!existsSync(join(src, entry))) continue;
    for (const old of [`${stem}.mts`, `${stem}.mjs`]) {
      if (!existsSync(join(src, old)) && existsSync(join(target, old))) { rmSync(join(target, old)); removed.push([old, entry]); }
    }
  }
  return removed;
}
for (const [old, entry] of removeSplitModules()) done.push(`${old} (removed: it is now ${entry})`);

/** The most a stack probe file is read: the first MiB is enough to find a gem, and a huge file cannot stall the install. */
const PROBE_BYTES = 1048576;
/** The names of the regular files directly in `root`, or [] when it cannot be listed. */
function rootFileNames(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name);
  } catch {
    return [];
  }
}
/** Adds `text` to `files` under `path` as an own data property, so a path named __proto__ is an ordinary key. */
const putFile = (files: Record<string, string>, path: string, text: string): void => { Object.defineProperty(files, path, { value: text, enumerable: true, writable: true, configurable: true }); };
/** Whether `path` resolves, through every link, to a place inside the real path `realRoot`. */
function insideRoot(realRoot: string, path: string): boolean {
  try {
    const rel = relative(realRoot, realpathSync(path));
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  } catch {
    return false;
  }
}
/**
 * StackFacts for core's stackPreset: each path under the project root that is a directory joins dirs, and each
 * regular file joins files with at most its first PROBE_BYTES bytes as UTF-8. A link, a FIFO or a failing call is
 * absent; with contained, so is a file whose real path is outside the root.
 */
function readStackFacts(root: string, paths: readonly string[], contained = false): ReadFacts {
  const facts: ReadFacts = { files: {}, dirs: [] };
  let realRoot: string | null = null;
  for (const rel of paths) {
    try {
      const path = join(root, rel);
      const stat = lstatSync(path);
      if (contained) {
        realRoot ??= realpathSync(root);
        if (!insideRoot(realRoot, path)) continue;
      }
      if (stat.isDirectory()) facts.dirs.push(rel);
      else if (stat.isFile()) putFile(facts.files, rel, readHead(path, Math.min(stat.size, PROBE_BYTES)));
    } catch {
      // unreadable: the path is absent
    }
  }
  return facts;
}
/** The first `max` bytes of a file as UTF-8 (fewer when it is shorter). */
function readHead(path: string, max: number): string {
  const buf = Buffer.alloc(max);
  const fd = openSync(path, 'r');
  try {
    let size = 0;
    while (size < max) {
      const n = readSync(fd, buf, size, max - size, size);
      if (n === 0) break;
      size += n;
    }
    return buf.subarray(0, size).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

// Files the project owns once installed: create them, never overwrite them.
let preset: StackPresetResult | null = null; // what stackPreset found, when this run creates the config
if (!existsSync(join(target, 'factory/factory.config.json'))) {
  const cfg: unknown = JSON.parse(readFileSync(join(src, 'factory/factory.config.json'), 'utf8'));
  // The factory's own config file, which always has these blocks.
  if (!isPlain(cfg) || !isPlain(cfg.slop) || !Array.isArray(cfg.slop.generated) || !isPlain(cfg.memory)) throw new TypeError('factory/factory.config.json in the factory has no slop or memory block.');
  cfg.checks = [];
  cfg.slop.ignorePaths = [];
  // This repository counts its recorded eval case fixtures apart; a new project has no such folder of the factory's.
  cfg.slop.generated = cfg.slop.generated.filter((g: unknown) => g !== 'evals/cases/**');
  cfg.memory.maxLessonsInBrief = DEFAULT_CONFIG.memory.maxLessonsInBrief; // this repository raises its own cap; a new project starts at the default
  delete cfg.regression; // this repository runs its regression check through scripts/regression-test.mts; a new project starts with it off unless its stack preset sets one (applied below)
  delete cfg.probes; // this repository opts into the JavaScript-only Never throws check (lesson L78), the Docs that change check (lesson L51) and the Known gaps check (lesson L119); a new project starts with all three off
  delete cfg.modelEvidence; // this repository records its model trials (evals/); a new project has no eval set
  delete cfg.planner; // this repository plans its own backlog (#385); a new project starts with the backlog planner off
  delete cfg.slop.rules; // this repository's rules are lesson checks on the factory's own code (L7, L46, L61); a new project writes its own
  // This repository's gardener scans itself with its own keep list; a new project would scan the factory's copied code
  // too, so it starts without one and opts in with the keep list docs/configuration.md gives.
  const collect = cfg.collect;
  if (isObject(collect) && Array.isArray(collect.sources)) collect.sources = collect.sources.filter((s: unknown) => dig(s, 'type') !== 'gardener');
  const names = rootFileNames(target);
  const facts = readStackFacts(target, stackReads(names, null));
  const followed = readStackFacts(target, stackReads(names, facts), true);
  for (const [path, text] of Object.entries(followed.files)) putFile(facts.files, path, text);
  preset = stackPreset(facts);
  writeFileSync(join(target, 'factory/factory.config.json'), `${JSON.stringify(preset.config ? applyPreset(cfg, preset.config) : cfg, null, 2)}\n`);
  done.push('factory/factory.config.json (new)');
}
if (!existsSync(join(target, 'factory/memory/lessons.json'))) { mkdirSync(join(target, 'factory/memory'), { recursive: true }); writeFileSync(join(target, 'factory/memory/lessons.json'), '[]\n'); copy('factory/LESSONS.md'); done.push('factory/memory/lessons.json (new)'); }
mkdirSync(join(target, 'factory/inbox'), { recursive: true });
if (!existsSync(join(target, 'factory/inbox/README.md'))) copy('factory/inbox/README.md');

const ignore = join(target, '.gitignore');
const current = existsSync(ignore) ? readFileSync(ignore, 'utf8') : '';
const wanted = ['factory/jobs/', 'factory/inbox/done/', 'factory/retro-proposals.md', '.factory/'].filter((l) => !current.split(/\r?\n/).includes(l));
if (wanted.length) { writeFileSync(ignore, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${current ? '\n' : ''}# Software factory\n${wanted.join('\n')}\n`); done.push('.gitignore'); }

if (!flags.has('--no-hook')) {
  const file = join(target, '.claude/settings.json');
  const settings: unknown = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const command = 'node "$CLAUDE_PROJECT_DIR/factory/bin/guard.mjs"';
  // The project's own file: one whose hooks cannot hold the hook stops the install, as it always has.
  if (!isObject(settings)) throw new TypeError('.claude/settings.json is not a JSON object.');
  settings.hooks ??= {};
  const hooks = settings.hooks;
  if (!isObject(hooks)) throw new TypeError('.claude/settings.json: hooks is not an object.');
  hooks.PreToolUse ??= [];
  const pre = hooks.PreToolUse;
  if (!JSON.stringify(pre).includes('factory/bin/guard.mjs')) {
    if (!Array.isArray(pre)) throw new TypeError('.claude/settings.json: hooks.PreToolUse is not a list.');
    pre.push({ matcher: 'Write|Edit', hooks: [{ type: 'command', command }] });
    writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
    done.push('.claude/settings.json (secret guard hook)');
  }
}

const section = `
## Software factory

This project has a software factory in \`factory/\`, run with the \`/factory\` skill.

- \`/factory run\` processes open GitHub issues labelled \`factory\`. \`/factory <description>\` builds one feature without an issue.
- \`node factory/bin/job.mjs\` is the only writer of job state. Never edit \`factory/jobs/*/job.json\`.
- Do not change \`factory/\` or \`.claude/agents/factory-*.md\` as part of feature work. Changes to the factory are reviewed by a human.
- Checks the factory enforces are in \`factory/factory.config.json\`. Run them with \`node factory/bin/checks.mjs\`.
- The stage agents live in \`.claude/agents/factory-*.md\`. The copies in \`.github/agents\` are generated from them.
`;
// CLAUDE.md is read by Claude Code; AGENTS.md by Copilot and most other agents. Both get the section.
for (const name of ['CLAUDE.md', 'AGENTS.md']) {
  const doc = join(target, name);
  const docText = existsSync(doc) ? readFileSync(doc, 'utf8') : '';
  if (!docText.includes('## Software factory')) { writeFileSync(doc, `${docText.trimEnd()}\n${section}`.trimStart()); done.push(name); }
}

let labels = 'skipped';
if (!flags.has('--no-labels')) {
  try {
    const labelSpecs: [string, string, string][] = [['factory', '1D76DB', 'Queued for the software factory'], ['factory:triage', 'BFD4F2', 'Filed by the factory collector; a human decides whether to build it'], ['factory:running', 'FBCA04', 'A factory is working on this ticket'], ['factory:needs-human', 'D93F0B', 'The factory is waiting on a person']];
    for (const [name, color, desc] of labelSpecs) {
      execFileSync('gh', ['label', 'create', name, '--color', color, '--description', desc, '--force'], { cwd: target, stdio: 'ignore' });
    }
    labels = 'created';
  } catch { labels = 'could not create them (is gh logged in, and does the project have a GitHub remote?)'; }
}

let skills = 'skipped';
if (!flags.has('--no-skills')) {
  try {
    const r: unknown = JSON.parse(execFileSync(process.execPath, [join(target, 'factory/bin/skills.mjs'), 'ensure'], { cwd: target, encoding: 'utf8', env: { ...process.env, FACTORY_ROOT: target } }));
    const installed = dig(r, 'installed');
    if (!Array.isArray(installed)) throw new TypeError('skills.mjs ensure printed no installed list');
    skills = installed.length ? `installed ${installed.flatMap((i: unknown) => dig(i, 'skills')).length} into .claude/skills` : 'all present';
  } catch (e) {
    skills = 'some could not be installed; run `node factory/bin/skills.mjs ensure` in the project to see why';
  }
}

console.log(`Installed the software factory into ${target}

Wrote:
${done.map((d) => `  ${d}`).join('\n')}
GitHub labels: ${labels}
Agent skills: ${skills}${preset ? `\n${describePreset(preset).join('\n')}` : ''}

Next:
${presetNextStep(preset).join('\n')}
  2. Commit the new files.
  3. Add the "factory" label to an issue, start Claude Code or GitHub Copilot in the project, and type: /factory run
`);
