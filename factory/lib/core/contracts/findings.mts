// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.
import type { ContractsMode } from '../config-types.mts';

/** What a contract finding is about. */
export type ContractRule = 'contract-missing' | 'contract-incomplete' | 'contract-no-requires' | 'contract-untested' | 'contract-unknown-criterion';

/** One contract finding: always blocking. */
export interface ContractFinding {
  kind: 'contract';
  rule: ContractRule;
  file: string;
  line: number;
  detail: string;
  severity: 'block';
  blocking: true;
}

/** What contractFindings gives. */
export interface ContractResult {
  mode: ContractsMode;
  findings: ContractFinding[];
  checked: number;
  skipped: string[];
  unchecked: Record<string, string[]>;
}

/** A contract finding at a 1-based line. */
export const finding = (rule: ContractRule, file: string, line: number, detail: string): ContractFinding => ({ kind: 'contract', rule, file, line, detail, severity: 'block', blocking: true });
