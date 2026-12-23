// The contracts area of factory/lib/core.mts (#576). Its public interface: exactly the names the single contracts.mts exported.
// Callers import from core.mts, not from here.
// Function contracts (#446): the gate check that a changed public function or class carries a doc block with a Requires:
// or Ensures: line, and that every contract tag names a criterion of the job's spec. It reads JavaScript and TypeScript
// export lines at column 0, C# public declarations and Python top-level definitions, each by line shape with no parser,
// so a shape it does not know is never a declaration: misreading only drops a check. Other languages are reported as not checked.
export { contractSourcePaths, contractTestPaths } from './scope.mts';
export { contractFindings } from './check.mts';
export { renderContracts } from './render.mts';
export type { ContractFinding, ContractResult, ContractRule } from './findings.mts';
