// Part of factory/lib/core.mts: the presets area (#576), whose public names presets/index.mts lists.
// Laying a preset's config over the project's config without losing anything.
// Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { isPlain, ownField } from '../values.mts';

/**
 * Merges a preset's `config` into `cfg` without losing anything: an array keeps its base (cfg's value, else the same
 * path in `defaults`) and gains the items not already in it, a plain object merges key by key, anything else is
 * replaced. Returns a new object and is idempotent.
 */
export function applyPreset(cfg: unknown, config: unknown, defaults: unknown = DEFAULT_CONFIG): Record<string, unknown> {
  const base = isPlain(cfg) ? cfg : {};
  return isPlain(config) ? mergePreset(base, config, defaults) : structuredClone(base);
}

function mergePreset(base: Record<string, unknown>, add: Record<string, unknown>, defaults: unknown): Record<string, unknown> {
  const out = structuredClone(base);
  for (const key of Object.keys(add)) {
    const value = add[key];
    const has = Object.hasOwn(base, key);
    let next: unknown;
    if (Array.isArray(value)) {
      const from = has ? base[key] : ownField(defaults, key);
      const list: unknown[] = Array.isArray(from) ? structuredClone(from) : [];
      const seen = new Set(list.map((item) => JSON.stringify(item)));
      for (const item of value) {
        const text = JSON.stringify(item);
        if (!seen.has(text)) { seen.add(text); list.push(structuredClone(item)); }
      }
      next = list;
    } else if (isPlain(value)) {
      const inBase = has ? base[key] : undefined;
      next = mergePreset(isPlain(inBase) ? inBase : {}, value, ownField(defaults, key));
    } else next = structuredClone(value);
    Object.defineProperty(out, key, { value: next, enumerable: true, writable: true, configurable: true });
  }
  return out;
}
