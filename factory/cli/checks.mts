#!/usr/bin/env node
// Runs the same checks the gate runs, in any directory. The builder uses this before handing off.
//   node factory/bin/checks.mjs [dir]
// In a git checkout whose tree is clean before and after the run, and whose HEAD did not move, it records the results
// against HEAD (recordCheckRun), so the gate can reuse a passing run of the same commit instead of running it again.
import { resolve } from 'node:path';
import { loadConfig } from '../lib/env.mts';
import { recordCheckRun, runChecks, tail, treeState } from '../lib/checks.mts';
import { dig } from '../lib/core/values.mts';

const dir = resolve(process.argv[2] || process.cwd());
const before = treeState(dir);
// The config's `checks` list; a config without one has the checks detected.
const checks = dig(loadConfig(), 'checks');
const { results, pass, none } = runChecks(dir, { checks: Array.isArray(checks) ? checks : null });
if (none) console.log('WARNING: no checks configured or detected. Add `checks` to factory/factory.config.json.');
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.cmd}  (${Math.round(r.ms / 1000)}s)`);
  if (!r.pass) console.log(`${tail(r.out, 80)}\n`);
}
const recorded = recordCheckRun(dir, before, treeState(dir), results);
if (recorded) console.log(`Recorded for commit ${recorded.slice(0, 12)}: the gate reuses each passing check while HEAD stays this commit and the tree stays clean.`);
else if (before) console.log('Not recorded: the tree had uncommitted changes, or HEAD moved during the run. Commit everything and run the checks again so the gate can reuse them.');
process.exit(pass ? 0 : 1);
