// Part of factory/lib/core.mts: the routing area (#576), whose public names routing/index.mts lists.
// Where a risk stands in RISKS, which the reviewer rules compare.
// Callers import from core.mts, not from here.
import { RISKS } from '../config/index.mts';

/** Where a risk stands in RISKS, -1 for anything that is not one: RISKS.indexOf for a value from outside. */
export const riskIndex = (risk: unknown): number => RISKS.findIndex((r) => r === risk);
