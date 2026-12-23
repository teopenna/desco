// The files of a job folder and the few plain file calls the job program needs, so that no command file imports
// node:fs itself (#588). Each function is the one call the command used to make. Imports env.mts, never the reverse.
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobDir } from './env.mts';
import { dig } from './core/values.mts';
import type { Dirent } from 'node:fs';

/** Creates the file `path` holding `text`, only when nothing is there yet (flag 'wx'): false when something is (EEXIST). Any other error is thrown. */
export function createFile(path: string, text: string): boolean {
  try { writeFileSync(path, text, { flag: 'wx' }); } catch (e) { if (dig(e, 'code') === 'EEXIST') return false; throw e; }
  return true;
}

/**
 * Creates `name` in the job's folder holding `text`, only when nothing is there yet (opened with 'wx'): false when a
 * file already is (EEXIST). Any other error is thrown.
 */
export function createJobFile(id: string, name: string, text: string): boolean {
  let fd: number;
  try { fd = openSync(join(jobDir(id), name), 'wx'); } catch (e) { if (dig(e, 'code') === 'EEXIST') return false; throw e; }
  try { writeFileSync(fd, text); } finally { closeSync(fd); }
  return true;
}

/** What stat (following links) says of `path`: whether it is a regular file and its size, or the code it failed with (possibly undefined). Never throws. */
export function fileStat(path: string): { ok: true; file: boolean; size: number } | { ok: false; code: unknown } {
  try { const st = statSync(path); return { ok: true, file: st.isFile(), size: st.size }; } catch (e) { return { ok: false, code: dig(e, 'code') }; }
}

/** The entries of the folder `dir`, each with whether it is a folder (readdirSync with file types); a folder that cannot be read throws. */
export function folderEntries(dir: string): { name: string; directory: boolean }[] {
  return readdirSync(dir, { withFileTypes: true }).map((d) => ({ name: d.name, directory: d.isDirectory() }));
}

/** Whether `path` is a folder (lstat: a link to one is not); a path that cannot be looked at is not. Never throws. */
export function isFolder(path: string): boolean {
  try { return lstatSync(path).isDirectory(); } catch { return false; }
}

/** Whether `path` is a regular file (lstat: a link or a folder is not); a path that cannot be looked at is not. Never throws. */
export function isRegularFile(path: string): boolean {
  try { return lstatSync(path).isFile(); } catch { return false; }
}

/** Whether `name` exists in the job's folder, as a file or anything else (existsSync: a broken link is not there). */
export function jobFileExists(id: string, name: string): boolean {
  return existsSync(join(jobDir(id), name));
}

/** The path of `name` in the job's folder. */
export function jobFilePath(id: string, name: string): string {
  return join(jobDir(id), name);
}

/** The size in bytes of `name` in the job's folder, null when it is missing or not a regular file (lstat: a link is not one). */
export function jobFileSize(id: string, name: string): number | null {
  try {
    const st = lstatSync(join(jobDir(id), name));
    return st.isFile() ? st.size : null;
  } catch {
    return null;
  }
}

/** What lstat (not following links) says of `path`: whether it is a regular file, or the code it failed with (possibly undefined). Never throws. */
export function linkStat(path: string): { ok: true; file: boolean } | { ok: false; code: unknown } {
  try { return { ok: true, file: lstatSync(path).isFile() }; } catch (e) { return { ok: false, code: dig(e, 'code') }; }
}

/** Makes the folder `dir` and any parent it lacks; one that exists is left as it is. */
export function makeDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

/** Makes the folder `dir` alone: its parent must exist, and a folder already there throws. */
export function makeFolder(dir: string): void {
  mkdirSync(dir);
}

/** Makes the job's folder, whose parent must exist; one that is already there throws (EEXIST): the folder is the job's claim. */
export function makeJobDir(id: string): void {
  mkdirSync(jobDir(id));
}

/** Whether anything is at `path` (existsSync: a broken link is not there). */
export function pathExists(path: string): boolean {
  return existsSync(path);
}

/** The entries of the folder `dir` with their types (readdirSync withFileTypes), or null when it cannot be read. */
export function readDirEntries(dir: string): Dirent[] | null {
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return null; }
}

/** The bytes of `file`; a missing or unreadable file throws. */
export function readFileBytes(file: string): Buffer {
  return readFileSync(file);
}

/** The text of `name` in the job's folder, read as UTF-8; a missing or unreadable file throws. */
export function readJobFile(id: string, name: string): string {
  return readFileSync(join(jobDir(id), name), 'utf8');
}

/** A file's text as utf8, or the code it failed to read with (dig of the error's code: possibly undefined). Never throws. */
export function readTextFile(file: string): { ok: true; text: string } | { ok: false; code: unknown } {
  try { return { ok: true, text: readFileSync(file, 'utf8') }; } catch (e) { return { ok: false, code: dig(e, 'code') }; }
}

/**
 * The bytes of `file` when it is a regular file (not a link, folder or device) of at most `max` bytes, else null.
 * Never throws, and says nothing: a missing or odd file only means a value is recorded as unknown.
 */
export function regularFileBytes(file: string, max = Infinity): Buffer | null {
  try {
    const st = lstatSync(file);
    return st.isFile() && st.size <= max ? readFileSync(file) : null;
  } catch { return null; }
}

/** The text of `file` as UTF-8 when it is a regular file (lstat: a link is not one), else null; one that cannot be read gives null. Never throws. */
export function regularFileText(file: string): string | null {
  try {
    return lstatSync(file).isFile() ? readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

/** Removes the file `path` (unlinkSync); a file that cannot be removed throws. */
export function removeFile(path: string): void {
  unlinkSync(path);
}

/** Removes the job's folder, which must be empty; one that cannot be removed throws. */
export function removeJobDir(id: string): void {
  rmdirSync(jobDir(id));
}

/** Removes `name` from the job's folder; a file that cannot be removed throws. */
export function removeJobFile(id: string, name: string): void {
  unlinkSync(join(jobDir(id), name));
}

/** Removes `name` from the job's folder when it is there (rmSync with force): a missing one is no error. */
export function removeJobFileIfPresent(id: string, name: string): void {
  rmSync(join(jobDir(id), name), { force: true });
}

/** Removes whatever is at `path`, a folder with all it holds when `recursive` (rmSync with force): nothing there is no error. */
export function removePath(path: string, recursive = false): void {
  rmSync(path, { recursive, force: true });
}

/** Removes the folder `path` with all it holds (rmSync recursive and forced, retried five times); nothing there is no error, any other failure throws. */
export function removeTree(path: string): void {
  rmSync(path, { recursive: true, force: true, maxRetries: 5 });
}

/** Renames `from` to `to` (renameSync); a failure throws. */
export function renamePath(from: string, to: string): void {
  renameSync(from, to);
}

/** Writes `bytes` as the file `path`, replacing what is there (writeFileSync). */
export function writeFileBytes(path: string, bytes: Uint8Array): void {
  writeFileSync(path, bytes);
}

/** Writes `content` as the job file `name` byte for byte, adding no newline as writeJobFile does; the job folder must exist. */
export function writeJobFileAsIs(id: string, name: string, content: string): void {
  writeFileSync(join(jobDir(id), name), content);
}

/** Writes `text` as the file `path`, replacing what is there (writeFileSync). */
export function writeTextFile(path: string, text: string): void {
  writeFileSync(path, text);
}
