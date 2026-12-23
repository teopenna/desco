// Part of the job program (factory/cli/job.mts): the command line as the commands read it: flags and words (parseArgs) (#582).


/** A flag's value: the text after it, or true when it is bare. */
export type FlagValue = string | true;

/** A flag's value as text: a bare flag reads as "true", as a template prints it. */
export const flagText = (v: FlagValue | undefined): string | undefined => (v === undefined ? undefined : String(v));

/** The command line as parseArgs reads it. */
export interface Args {
  _: string[];
  flags: Record<string, FlagValue>;
  /** Every flag in command-line order; absent when a command is run on behalf of a ticket comment (quietly). */
  repeated?: [string, FlagValue][];
}

/** `{ _, flags, repeated }`: the words, each flag's last value (true when bare), and every flag occurrence as a `[flag, value]` pair in command-line order. */
export function parseArgs(argv: readonly string[]): Args {
  const repeated: [string, FlagValue][] = [];
  const out: Args = { _: [], flags: {}, repeated };
  const set = (flag: string, value: FlagValue): void => { out.flags[flag] = value; repeated.push([flag, value]); };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    const next = argv[i + 1];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) set(a.slice(2, eq), a.slice(eq + 1));
      else if (next !== undefined && !next.startsWith('--')) { set(a.slice(2), next); i++; }
      else set(a.slice(2), true);
    } else out._.push(a);
  }
  return out;
}
