// Everything that touches the outside world: the filesystem, git, gh, and shell commands.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONFIG,
  mergeConfig,
  notesLockHeld,
} from './core.mts';
import { dig } from './core/values.mts';

/** What gitTry and gitRaw give: git's exit code (null when it did not exit), stdout and stderr. */
export interface GitResult {
  ok: boolean;
  code: number | null;
  out: string;
  err: string;
}

/** gh's options: `input` for its stdin, and `timeout` in milliseconds. */
export interface GhOptions {
  input?: string;
  timeout?: number;
}

/** What ghTry gives: gh's trimmed stdout, or why it failed. */
export interface GhResult {
  ok: boolean;
  out: string;
  err: string;
}

/** What sh gives: the exit code (1 when the command did not exit), stdout and stderr joined, and the time it took. */
export interface ShResult {
  code: number;
  out: string;
  ms: number;
}

/** What shWithin gives: as sh, without the output, and whether the time ran out. */
export interface ShWithinResult {
  code: number;
  ms: number;
  timedOut: boolean;
}

/** What readConfigAt gives: the parsed config file, or why it could not be read. */
export interface ConfigAt {
  cfg: unknown;
  error: string | null;
}

/** Picks, from the tracked files, the paths to read. */
export type PickFiles = (files: string[]) => Iterable<string>;

/** One tracked file's path and what was read from it. */
export type TrackedSource<T> = { path: string } & T;

/** The tracked files under a root, and what was read from the picked ones. */
export interface Tracked<T> {
  files: string[];
  sources: TrackedSource<T>[];
}

/** What saveJob and writeJobFile need of a job: its id, which names its folder. */
export interface JobFile {
  id: string;
  updatedAt?: string;
}

const here = dirname(fileURLToPath(import.meta.url));

// These scripts are also checked out inside every job worktree. Whichever copy runs, state must
// land in the main checkout, so resolve the root through git's common dir.
function findRoot() {
  if (process.env.FACTORY_ROOT) return resolve(process.env.FACTORY_ROOT);
  const guess = resolve(here, '../..');
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: guess, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return resolve(dirname(common));
  } catch {
    return guess;
  }
}

export const ROOT = findRoot();
export const FACTORY_DIR = join(ROOT, 'factory');
export const JOBS_DIR = join(FACTORY_DIR, 'jobs');
export const GH_ENABLED = !process.env.FACTORY_NO_GH;
export const MEMORY_DIR = join(FACTORY_DIR, 'memory');
const LESSONS_FILE = join(MEMORY_DIR, 'lessons.json');

/** The factory's memory. Committed to the repository, so it survives clones and is shared by the team. */
export function loadLessons(): unknown {
  return existsSync(LESSONS_FILE) ? JSON.parse(readFileSync(LESSONS_FILE, 'utf8')) : [];
}

export function saveLessons(lessons: unknown, rendered: string): void {
  mkdirSync(MEMORY_DIR, { recursive: true });
  writeFileSync(LESSONS_FILE, `${JSON.stringify(lessons, null, 2)}\n`);
  writeFileSync(join(FACTORY_DIR, 'LESSONS.md'), rendered);
}

/** A filesystem error's code, without its message, which holds an absolute path: e.code when it is a non-empty string, else unknown. */
export const errorCode = (e: unknown): string => { const code = dig(e, 'code'); return typeof code === 'string' && code ? code : 'unknown'; };

// Research notes (#320): committed like the lessons. job.mjs note is the only writer, and only while it holds notes.json.lock (withNotesLock).
export const NOTES_FILE = join(MEMORY_DIR, 'notes.json');

/** notes.json's text, or null when there is no file. Any other read error is thrown. */
export function readNotesFile(): string | null {
  try { return readFileSync(NOTES_FILE, 'utf8'); } catch (e) { if (dig(e, 'code') === 'ENOENT') return null; throw e; }
}

/** The headless orchestrator's lock, .factory/runner.lock under `root`: its text, or null on any read error. */
export function readRunnerLock(root: string = ROOT): string | null {
  try { return readFileSync(join(root, '.factory', 'runner.lock'), 'utf8'); } catch { return null; }
}

/** The text of the headless runner's durable state, `.factory/runner-state.json`, or null when there is none. */
export function readRunnerStateText(root: string = ROOT): string | null {
  try { return readFileSync(join(root, '.factory', 'runner-state.json'), 'utf8'); } catch { return null; }
}

/** Is process pid running? This process's own pid is not: a lock naming it was left by an earlier process the pid was reused from. */
export function alive(pid: number): boolean {
  if (pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return dig(e, 'code') === 'EPERM'; }
}

/**
 * Takes `<file>.lock`: true when this process now holds it, false when a live command does. The lock is created with
 * its content in one step (a temp file hard-linked into place), so a lock that cannot be read really is broken; a
 * broken, old or dead one is removed and the create tried once more. Any other filesystem error is thrown.
 */
function takeFileLock(lock: string): boolean {
  const tmp = `${lock}.${process.pid}.tmp`;
  const create = () => {
    writeFileSync(tmp, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    try { linkSync(tmp, lock); return true; } catch (e) { if (dig(e, 'code') === 'EEXIST') return false; throw e; } finally { unlinkSync(tmp); }
  };
  if (create()) return true;
  let text: string | null = null;
  try { text = readFileSync(lock, 'utf8'); } catch (e) { if (dig(e, 'code') !== 'ENOENT') throw e; }
  if (text !== null) {
    if (notesLockHeld(text, Date.now(), alive)) return false;
    try { unlinkSync(lock); } catch (e) { if (dig(e, 'code') !== 'ENOENT') throw e; }
  }
  return create();
}

/**
 * Runs fn() while holding `<file>.lock`, for a memory file under factory/memory written by the `command` command, and
 * returns what it returns. The lock is removed afterwards while it still names this process.
 */
export function withFileLock<T>(file: string, command: string, fn: () => T): T {
  const lock = `${file}.lock`;
  const name = `factory/memory/${basename(file)}`;
  let taken: boolean;
  try {
    mkdirSync(MEMORY_DIR, { recursive: true });
    taken = takeFileLock(lock);
  } catch (e) {
    throw new Error(`Could not take ${name}.lock (${errorCode(e)}); nothing was changed.`);
  }
  if (!taken) throw new Error(`Another ${command} command is writing ${name}; run this one again.`);
  try {
    return fn();
  } finally {
    try { if (dig(JSON.parse(readFileSync(lock, 'utf8')), 'pid') === process.pid) unlinkSync(lock); } catch { /* another process's lock, or none: leave it */ }
  }
}

/** Runs withFileLock for notes.json with the note command's messages, and returns what fn() returns. */
export function withNotesLock<T>(fn: () => T): T {
  return withFileLock(NOTES_FILE, 'note', fn);
}

/** Replaces `file` with text through a temp file named for this process; on a failure the temp file is removed and the error thrown. */
function replaceFile(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* never written */ }
    throw e;
  }
}

/** Replaces notes.json with text through a temp file named for this process; on a failure the temp file is removed and the error thrown. */
export function saveNotes(text: string): void {
  replaceFile(NOTES_FILE, text);
}

// Module prose (#323): committed like the notes, beside the atlas and never inside it. job.mjs prose is the only
// writer, and only while it holds the file's lock (withFileLock).
export const PROSE_FILE = join(MEMORY_DIR, 'atlas-prose.json');

/** atlas-prose.json's text, or null when there is no file. Any other read error is thrown. */
export function readAtlasProseFile(): string | null {
  try { return readFileSync(PROSE_FILE, 'utf8'); } catch (e) { if (dig(e, 'code') === 'ENOENT') return null; throw e; }
}

/** Replaces atlas-prose.json with text through a temp file named for this process; on a failure the error is thrown. */
export function saveAtlasProse(text: string): void {
  replaceFile(PROSE_FILE, text);
}

/** The factory's config as the main checkout has it, or as the checkout at `root` has it. */
export function loadConfig(root: string = ROOT): unknown {
  const file = join(root, 'factory', 'factory.config.json');
  if (!existsSync(file)) return DEFAULT_CONFIG;
  return mergeConfig(DEFAULT_CONFIG, JSON.parse(readFileSync(file, 'utf8')));
}

/** The raw config file under `dir` (a job's worktree): `{ cfg: null, error: null }` when there is none. Never throws. */
export function readConfigAt(dir: string): ConfigAt {
  const file = join(dir, 'factory', 'factory.config.json');
  if (!existsSync(file)) return { cfg: null, error: null };
  try { return { cfg: JSON.parse(readFileSync(file, 'utf8')), error: null }; } catch (e) { return { cfg: null, error: `not valid JSON: ${String(dig(e, 'message'))}` }; }
}

export function git(args: readonly string[], cwd: string = ROOT): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
}

export function gitTry(args: readonly string[], cwd: string = ROOT): GitResult {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

/** git's stdout as bytes, for a blob that may not be text; a failure throws as git does. */
export function gitBytes(args: readonly string[], cwd: string = ROOT): Buffer {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

/** Like gitTry, but stdout is left untouched: for output whose leading blank lines carry line numbers. */
export function gitRaw(args: readonly string[], cwd: string = ROOT): GitResult {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, code: r.status, out: r.stdout || '', err: (r.stderr || '').trim() };
}

/** Runs gh. `timeout` (ms, when a finite number above 0) kills it and throws, so ghTry returns ok: false. */
export function gh(args: readonly string[], { input, timeout }: GhOptions = {}): string {
  if (!GH_ENABLED) throw new Error('GitHub is disabled (FACTORY_NO_GH is set)');
  // FACTORY_GH names a Node script that stands in for gh, so tests can play the host on every OS.
  const stub = process.env.FACTORY_GH;
  const [cmd, pre]: [string, string[]] = stub ? [process.execPath, [stub]] : ['gh', []];
  const limit = typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0 ? { timeout } : {};
  return execFileSync(cmd, [...pre, ...args], { cwd: ROOT, encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...limit }).trim();
}

export function ghTry(args: readonly string[], opts?: GhOptions): GhResult {
  if (!GH_ENABLED) return { ok: false, out: '', err: 'GitHub disabled' };
  try { return { ok: true, out: gh(args, opts), err: '' }; } catch (e) { return { ok: false, out: '', err: String(dig(e, 'stderr') || dig(e, 'message')).trim() }; }
}

export function sh(cmd: string, cwd?: string): ShResult {
  const started = Date.now();
  const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CI: '1' } });
  return { code: r.status === null ? 1 : r.status, out: `${r.stdout || ''}${r.stderr || ''}`, ms: Date.now() - started };
}

/** Runs the Node script `script` in `cwd` with this Node, killed after `timeoutMs`; its output is read and dropped, and a failure throws as execFileSync does. */
export function runNodeScript(script: string, cwd: string, timeoutMs: number): void {
  execFileSync(process.execPath, [script], { cwd, timeout: timeoutMs, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, windowsHide: true });
}

// The child that runs shWithin's command: it starts the command through the shell (its own process group outside
// Windows) and, when the time is up, ends the whole tree, as the headless runner's killTree does, then exits 124.
// Killing only the shell would leave a looping test process running.
const WITHIN = [
  "const { spawn, execFileSync } = require('node:child_process');",
  'const [ms, cmd] = process.argv.slice(1);',
  "const win = process.platform === 'win32';",
  "const child = spawn(cmd, { shell: true, stdio: 'ignore', detached: !win });",
  'const timer = setTimeout(() => {',
  "  try { if (win) execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(-child.pid, 'SIGKILL'); } catch {}",
  '  process.exit(124);',
  '}, Number(ms));',
  "child.on('exit', (code) => { clearTimeout(timer); process.exit(code === null ? 1 : code); });",
  "child.on('error', () => { clearTimeout(timer); process.exit(1); });",
].join('\n');

/**
 * sh with a time limit (#487): when `timeoutMs` passes, the command and every process it started are ended, and
 * `timedOut` says so (its code is then 124). For runs that a change to the code can send into a loop, such as a
 * mutant's test run. The output is not kept.
 */
export function shWithin(cmd: string, cwd: string | undefined, timeoutMs: number): ShWithinResult {
  const started = Date.now();
  const r = spawnSync(process.execPath, ['-e', WITHIN, String(timeoutMs), cmd], { cwd, stdio: 'ignore', timeout: timeoutMs + 60000, env: { ...process.env, CI: '1' } });
  const code = r.status === null ? 1 : r.status;
  return { code, ms: Date.now() - started, timedOut: code === 124 };
}

/**
 * The worktree's tracked files and the sources spec-done reads from them: `{ files, sources }`, files every path
 * `git ls-files -z` lists, in git's order, sources `[{ path, text }]` for each path `pick(files)` returns that is a
 * regular file, read as UTF-8 (invalid bytes become U+FFFD). A link, a deleted path and a path that cannot be read are
 * skipped: following a link to a pipe could hang spec-done. A falsy or missing worktree gives `{ files: [], sources: [] }`.
 */
export function worktreeSources(worktree: string | null | undefined, pick: PickFiles): Tracked<{ text: string }> {
  if (!worktree || !existsSync(worktree)) return { files: [], sources: [] };
  return readTracked(worktree, pick, (file) => ({ text: readFileSync(file, 'utf8') }));
}

/**
 * The tracked files under `root` and the bytes of those `pick(files)` returns: `{ files, sources }`, sources
 * `[{ path, bytes }]`, bytes a Buffer. A path that is not a regular file, or cannot be read, is skipped.
 */
export function trackedFileBytes(root: string, pick: PickFiles): Tracked<{ bytes: Buffer }> {
  return readTracked(root, pick, (file) => ({ bytes: readFileSync(file) }));
}

/** `git ls-files -z` under `root`, and `{ path, ...read(file) }` for each picked path that is a regular file and reads. */
function readTracked<T extends object>(root: string, pick: PickFiles, read: (file: string) => T): Tracked<T> {
  const files = git(['ls-files', '-z'], root).split('\0').filter(Boolean);
  const sources: TrackedSource<T>[] = [];
  for (const path of pick(files)) {
    const file = join(root, path);
    try { if (lstatSync(file).isFile()) sources.push({ path, ...read(file) }); } catch { /* deleted or unreadable */ }
  }
  return { files, sources };
}

// The repo atlas (#319): a cache of the main checkout, in the folder install.mjs keeps out of git.
export const ATLAS_FILE = join(ROOT, '.factory', 'atlas.json');

/**
 * The parsed ATLAS_FILE: undefined when lstat finds no file there (ENOENT); null when the path is not a regular file
 * (a directory, a symbolic link, which is not followed), lstat fails any other way, the read fails or the text is not
 * JSON. Never throws.
 */
export function readAtlas(): unknown {
  try {
    if (!lstatSync(ATLAS_FILE).isFile()) return null;
  } catch (e) {
    return dig(e, 'code') === 'ENOENT' ? undefined : null;
  }
  try {
    return JSON.parse(readFileSync(ATLAS_FILE, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Writes the atlas text to ATLAS_FILE through a temp file named for this process, renamed into place: 'unchanged'
 * when the file already holds these bytes, else 'written'. On a failure the temp file is removed and the error thrown.
 */
export function saveAtlas(text: string): 'unchanged' | 'written' {
  const bytes = Buffer.from(text, 'utf8');
  try { if (lstatSync(ATLAS_FILE).isFile() && readFileSync(ATLAS_FILE).equals(bytes)) return 'unchanged'; } catch { /* missing or unreadable: write it */ }
  const tmp = `${ATLAS_FILE}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(ATLAS_FILE), { recursive: true });
    writeFileSync(tmp, bytes);
    renameSync(tmp, ATLAS_FILE);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* never written */ }
    throw e;
  }
  return 'written';
}

export function jobDir(id: string): string { return join(JOBS_DIR, id); }

/** A job's `key`, which every job.json the factory writes holds as a string: reading a job.json without it throws, as reading one that is not JSON does. */
function jobText(job: unknown, key: 'id' | 'createdAt'): string {
  const value = dig(job, key);
  if (typeof value !== 'string') throw new TypeError(`a job.json has no ${key}`);
  return value;
}

export function listJobs(): unknown[] {
  if (!existsSync(JOBS_DIR)) return [];
  return readdirSync(JOBS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(JOBS_DIR, d.name, 'job.json')))
    .map((d): unknown => JSON.parse(readFileSync(join(JOBS_DIR, d.name, 'job.json'), 'utf8')))
    .sort((a, b) => jobText(a, 'createdAt').localeCompare(jobText(b, 'createdAt')));
}

/** The name of every directory under factory/jobs, with or without a job.json: the ids already taken. */
export function listJobIds(): string[] {
  if (!existsSync(JOBS_DIR)) return [];
  return readdirSync(JOBS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
}

/** Accepts a full job id, or an issue number. Looks in `jobs` when the caller has already read the list. */
export function loadJob(ref: unknown, jobs: readonly unknown[] = listJobs()): unknown {
  const key = String(ref || '').replace(/^#/, '');
  if (!key) throw new Error('No job was named: give its id or issue number. Run: node factory/bin/job.mjs list');
  const job = jobs.find((j) => dig(j, 'id') === key) || jobs.find((j) => String(dig(j, 'issue')) === key) || jobs.find((j) => jobText(j, 'id').startsWith(`${key}-`));
  if (!job) throw new Error(`No job matches "${ref}". Run: node factory/bin/job.mjs list`);
  return job;
}

// The ids of the jobs this process saved, so a command can share exactly those when it ends (team.share).
export const savedJobIds = new Set<string>();

export function saveJob<J extends JobFile>(job: J): J {
  savedJobIds.add(job.id);
  const stamped: JobFile = job;
  stamped.updatedAt = new Date().toISOString();
  const dir = jobDir(job.id);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, 'job.json.tmp');
  writeFileSync(tmp, `${JSON.stringify(job, null, 2)}\n`);
  renameSync(tmp, join(dir, 'job.json'));
  return job;
}

export function writeJobFile(job: JobFile, name: string, content: string): void {
  mkdirSync(jobDir(job.id), { recursive: true });
  writeFileSync(join(jobDir(job.id), name), content.endsWith('\n') ? content : `${content}\n`);
}

export function jobFiles(id: string): string[] {
  const dir = jobDir(id);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
}
