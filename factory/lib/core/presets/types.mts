// Part of factory/lib/core.mts: the presets area (#576), whose public names presets/index.mts lists.
// The shapes a stack preset reads and gives: StackFacts, the config it adds and the result of choosing one.
// Callers import from core.mts, not from here.

/**
 * What a preset reads of a project (StackFacts): the text of each file read, by its path from the root, and the probe
 * paths that are directories. stackPreset and stackReads hand a preset only copies they built, of strings alone.
 */
export interface StackFacts {
  files: Readonly<Record<string, string>>;
  dirs: readonly string[];
}

/** One check a preset adds: its name, its command and, when it writes JUnit or TRX, where the results go. */
export interface PresetCheck {
  name: string;
  cmd: string;
  results?: string;
}

/** One flag rule a preset adds to slop.rules. */
export interface PresetSlopRule {
  name: string;
  pattern: string;
  paths: string[];
  message: string;
  severity: 'flag';
}

/** The config a built-in preset gives, laid over the project's config by applyPreset. */
export interface PresetConfig {
  approval?: { escalatePaths: string[] };
  setup?: string[];
  checks?: PresetCheck[];
  regression?: { cmd: string; paths: readonly string[]; results?: string };
  slop?: { rules: PresetSlopRule[] };
}

/** A built-in stack preset (STACK_PRESETS). */
export interface StackPresetDef {
  id: string;
  name: string;
  note: string;
  probes: readonly string[];
  rootGlobs?: readonly string[];
  follow?: (facts: StackFacts) => string[];
  detect: (facts: StackFacts) => boolean;
  config: (facts: StackFacts) => PresetConfig;
}

/** What stackPreset returns: the one preset that applies with its config, else null for both, and every matched id. */
export interface StackPresetResult {
  stack: { id: string; name: string; note: string } | null;
  matched: string[];
  config: Record<string, unknown> | null;
}
