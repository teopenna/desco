// Part of the job program (factory/cli/job.mts): what is read and opened at load (config, the config refusal, tracker, code host, labels), the output helpers with their sink, and the command table (#582).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  TERMINAL,
  acceptanceConfigProblems,
  contractsConfigProblems,
  coordinatorConfigProblems,
  customReviewerPath,
  customReviewerProblems,
  customReviewers,
  duplicationConfigProblems,
  evidenceConfigProblems,
  growthConfigProblems,
  hostChoice,
  learningConfigProblems,
  mutationConfigProblems,
  recordsConfigProblems,
  specSizeConfigProblems,
  strictCompilerConfigProblems,
  teamConfigProblems,
  yieldConfigProblems,
} from '../../lib/core.mts';
import {
  ROOT,
  loadConfig,
} from '../../lib/env.mts';
import { openCodeHost, openTracker } from '../../lib/hosts.mts';
import { dig, isOneOf, isPlain } from '../../lib/core/values.mts';
import type { Config } from '../../lib/core/config-types.mts';
import type { Args } from './args.mts';

/**
 * Is `x` the factory's config as loadConfig gives it: DEFAULT_CONFIG with factory.config.json laid over it? Only that it
 * is an object is checked here; the blocks a wrong value would break are checked by the config problems below, which
 * stop the script, and every other value is read as the file gives it, as before the script was typed.
 */
function isConfig(x: unknown): x is Config {
  return isPlain(x);
}

const loaded = loadConfig();
if (!isConfig(loaded)) throw new TypeError('factory/factory.config.json must hold one JSON object.');
export const cfg = loaded;
export const SELF = 'node factory/bin/job.mjs';

// While a command runs on behalf of a ticket comment, its output is captured instead of printed.
let sink: string[] | null = null;
export function fail(msg: string): never { if (sink) throw new Error(msg); console.error(`ERROR: ${msg}`); process.exit(1); }
export function say(msg: string): void { if (sink) sink.push(msg); else console.log(msg); }

// Where tickets live and where pull requests are opened, as the config chooses; an unknown type stops every command here.
const hostProblems = [...acceptanceConfigProblems(cfg), ...mutationConfigProblems(cfg), ...yieldConfigProblems(cfg), ...hostChoice(cfg).problems, ...teamConfigProblems(cfg), ...coordinatorConfigProblems(cfg), ...recordsConfigProblems(cfg), ...contractsConfigProblems(cfg), ...strictCompilerConfigProblems(cfg), ...duplicationConfigProblems(cfg), ...growthConfigProblems(cfg), ...evidenceConfigProblems(cfg), ...specSizeConfigProblems(cfg), ...learningConfigProblems(cfg), ...customReviewerProblems(cfg)];
// A custom reviewer with no rules file would run with nothing to judge by (#483).
for (const [name] of customReviewers(cfg)) if (!existsSync(join(ROOT, customReviewerPath(name)))) hostProblems.push(`routing.custom names the reviewer "${name}", but ${customReviewerPath(name)} is missing: write its rules there, or remove it from routing.custom.`);
if (hostProblems.length) fail(hostProblems.join(' '));
export const tracker = openTracker(cfg);
export const codeHost = openCodeHost(cfg);

export const LABEL_RUNNING = `${dig(cfg, 'label')}:running`;
export const LABEL_HUMAN = `${dig(cfg, 'label')}:needs-human`;

/** Is `stage` one of the stages a job ends in? */
export const isTerminal = (stage: unknown): boolean => isOneOf(TERMINAL, stage);

/** The commands, by the name typed on the command line. */
export const commands: Record<string, (args: Args) => void> = {};

/** Runs another command with its output captured, for work done on behalf of a ticket comment. */
export function quietly(name: string, args: Args): { ok: boolean; out: string } {
  const out: string[] = [];
  sink = out;
  try {
    const command = commands[name];
    if (command === undefined) throw new TypeError(`No command is named "${name}".`);
    command(args);
    return { ok: true, out: out.join('\n') };
  } catch (e) { return { ok: false, out: String(dig(e, 'message')) }; } finally { sink = null; }
}
