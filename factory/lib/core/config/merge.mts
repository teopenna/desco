// Part of factory/lib/core.mts, split by area: the config area (laying a project's config on the defaults), whose index.mts lists its public names. Callers import from core.mts, not from here.
import { isPlain } from '../values.mts';

/** `over` laid on `base`: objects merge key by key, and anything else, a list included, replaces what was there. */
export function mergeConfig(base: unknown, over: unknown): unknown {
  if (over === undefined) return base;
  if (Array.isArray(base) || Array.isArray(over)) return over;
  if (isPlain(base) && isPlain(over)) {
    const out: Record<string, unknown> = { ...base };
    for (const k of Object.keys(over)) out[k] = k in base ? mergeConfig(base[k], over[k]) : over[k];
    return out;
  }
  return over;
}

// Stack presets (#117). A preset is ordinary config a new install adds when it recognises the project's stack.
// Django (#369) is the second and .NET (#370) the third.
// `detect(facts)` and `config(facts)` read StackFacts, { files: { <path>: <text> }, dirs: [<probe path>] }, which
// install.mjs reads for the paths stackReads names: every preset's probes, the root files its rootGlobs match, and the
// paths its follow(facts) lists from those; stackPreset passes them only those paths.
