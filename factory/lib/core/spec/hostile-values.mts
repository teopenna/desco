// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.
import { DEFAULT_CONFIG } from '../config/index.mts';
import { CRITERION_ITEM, fenced } from '../markdown.mts';
import type { CitingUnit } from './fixtures-and-test-names.mts';
import { holdsClaim, throwClaimList } from './null-safety.mts';
import { probe } from './probe.mts';
import type { Probe, ProbeCheck } from './probe.mts';
import { sectionsText } from './risks.mts';

// ---------------------------------------------------------------- hostile values behind a never-throws claim (lessons L120, L101)

const ANY_VALUE = /\bany (?:value|input|argument)\b/i;
const THROWING_GETTER = /\b(?:getter|get\(\)|toString|valueOf)\b[^|\n]*\bthrow/i;
// A whole-call fallback promised when a read inside the call throws.
const WHOLE_FALLBACK = /\b(?:if|when) (?:a(?:ny)?|one) (?:field|property|key|getter)(?: read)? throws\b/i;

/**
 * What stops a spec for lessons L120 and L101, when probes.throwClaims is set: a criterion that a function never throws
 * for any value with no Symbol() input and no throwing getter or toString in it or in ## Boundary probes (a criterion
 * may narrow the claim to any JSON value instead), and a whole-call fallback promised when a field read throws with no
 * Boundary probes row built with Object.defineProperty and a throwing getter, and no row where a helper catches its own
 * throw. Pure; never throws.
 */
export function missingHostileValues(spec: unknown, cfg: unknown = DEFAULT_CONFIG): ProbeCheck {
  const phrases = throwClaimList(cfg);
  if (typeof spec !== 'string' || !phrases.length) return { problems: [] };
  const lines = fenced(spec, true);
  const probesText = sectionsText(lines, ['boundary probes']);
  const problems: Probe[] = [];
  const items: CitingUnit[] = [];
  let item: CitingUnit | null = null;
  let inCriteria = false;
  for (const l of lines) {
    if (l.inFence) continue;
    const heading = /^##\s+(.*?)\s*$/.exec(l.line);
    // Group 1 always takes part in a match.
    if (heading) { inCriteria = (heading[1] ?? '').toLowerCase() === 'acceptance criteria'; item = null; continue; }
    if (!inCriteria) continue;
    const id = CRITERION_ITEM.exec(l.line)?.[1];
    if (id) items.push(item = { id: id.toUpperCase(), text: l.line });
    else if (item) item.text += ` ${l.line}`;
  }
  for (const c of items) {
    const claim = holdsClaim(c.text.toLowerCase(), phrases) && ANY_VALUE.test(c.text) && !/\bany JSON value\b/i.test(c.text);
    const where = `${c.text}\n${probesText}`;
    if (claim && !(/\bSymbol\(/.test(where) && THROWING_GETTER.test(where))) {
      problems.push(probe('any-value-unprobed', `Lesson L120: ${c.id} says a function never throws for any value, but neither it nor ## Boundary probes gives a Symbol() input and an object whose getter or toString throws. Add both, or narrow the claim to any JSON value.`));
    }
  }
  const claimed = sectionsText(lines, ['acceptance criteria', 'plan']);
  if (WHOLE_FALLBACK.test(claimed) && !(/\bdefineProperty\b/.test(probesText) && THROWING_GETTER.test(probesText) && /\bcatch(?:es)?\b/i.test(probesText))) {
    problems.push(probe('fallback-unprobed', 'Lesson L101: whole-call fallback claimed but no ## Boundary probes row puts a throwing getter (built with Object.defineProperty) behind a helper that catches: add a row expecting the fallback, and a row where a helper the function calls catches its own throw.'));
  }
  return { problems };
}
