// The runner's child processes: what one run of a process gives back, ending a process tree, and reading what a
// job.mjs call printed.
import { execFileSync } from 'node:child_process';
import { dig, isPlain } from '../core/values.mts';

/** A process that ran: its exit code or the signal that ended it, its output, and whether its time ran out. */
export interface ProcessRun {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  ms: number;
}

/** A process that could not start: the spawn error's code, else its message. */
interface SpawnFailure {
  failed: true;
  error: unknown;
}

export type Ran = ProcessRun | SpawnFailure;

/** Which kind of process a child is: an agent's CLI, or a job.mjs call. */
export type ChildKind = 'cli' | 'job';

/** What a runProcess call starts. */
export interface ProcessSpec {
  file: string;
  args: string[];
  stdin?: string;
  timeoutMs?: number;
  kind: ChildKind;
}

/** Ends `pid` and every process it started, at once. Failures are ignored: the tree may already be gone. */
export function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch { /* already gone */ }
}

/** One JSON object from a command's stdout, or null. */
export function jsonObject(text: string): Record<string, unknown> | null {
  try { const v: unknown = JSON.parse(text); return isPlain(v) ? v : null; } catch { return null; }
}

/** The first line of `text` that starts with ERROR:, or null. */
export const errorLine = (text: string): string | null => text.split(/\r?\n/).find((l) => l.startsWith('ERROR:')) ?? null;

/** What a job.mjs call that exited non-zero says: its ERROR: line, else its first non-blank stderr line, else its exit. */
export const scriptDetail = (name: unknown, r: ProcessRun): string => errorLine(r.stderr) ?? r.stderr.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? `${String(name)} exited ${String(r.code)}`;

/** An error's code when it is a string, else 'unknown'. */
export const codeOf = (e: unknown): string => { const code = dig(e, 'code'); return typeof code === 'string' ? code : 'unknown'; };
