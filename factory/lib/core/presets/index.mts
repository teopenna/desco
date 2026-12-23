// The presets area's public interface: exactly the names factory/lib/core/presets.mts exported (#576). Callers import from core.mts, not from here.
export type { StackFacts, PresetCheck, PresetSlopRule, PresetConfig, StackPresetDef, StackPresetResult } from './types.mts';
export { STACK_PRESETS, STACK_PROBES, STACK_ROOT_GLOBS, STACK_ROOT_MAX, STACK_FOLLOW_MAX } from './stacks.mts';
export { stackReads, stackPreset } from './detect.mts';
export { applyPreset } from './apply.mts';
export { describePreset, presetNextStep } from './describe.mts';
