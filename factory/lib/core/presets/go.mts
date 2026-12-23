// Part of factory/lib/core.mts: the presets area (#576), whose public names presets/index.mts lists.
// The Go preset: the modules go.mod requires, its migration tools, and the config it gives.
// Callers import from core.mts, not from here.
import { anyFile } from './java.mts';
import type { PresetCheck, PresetConfig, StackFacts } from './types.mts';

// ------------------------------------------------ Go (#372): a module at the root, with its migration tools

export const GO_MODULE = /^module[ \t]+\S/;
export const GOLANGCI_FILES = ['.golangci.yml', '.golangci.yaml', '.golangci.toml', '.golangci.json'];
export const SQLC_FILES = ['sqlc.yaml', 'sqlc.yml', 'sqlc.json'];
// Each migration tool: the module path go.mod requires it by, and the paths it writes that the default
// **/migrations/** misses. golang-migrate names its files <version>_<name>.up.sql and .down.sql wherever they live;
// goose and golang-migrate projects often use a singular migration folder; atlas keeps its desired schema in HCL or
// SQL files; sqlc reads the schema from the files its config names, by convention schema.sql or a schema folder.
interface GoTool {
  module: string;
  paths: readonly string[];
  file?: string;
  files?: readonly string[];
}
const GO_TOOLS: readonly GoTool[] = Object.freeze([
  { module: 'github.com/golang-migrate/migrate', paths: ['**/*.up.sql', '**/*.down.sql', '**/migration/**'] },
  { module: 'github.com/pressly/goose', paths: ['**/migration/**'] },
  { module: 'ariga.io/atlas', paths: ['**/schema.hcl', '**/*.schema.hcl', '**/schema.sql'], file: 'atlas.hcl' },
  { module: 'github.com/sqlc-dev/sqlc', paths: ['**/schema.sql', '**/schema/*.sql'], files: SQLC_FILES },
]);

/**
 * The module paths go.mod names in a require or tool directive, single-line or inside a block, with `//` comments
 * dropped. A major version suffix stays on the path (github.com/pressly/goose/v3), so callers match by prefix.
 */
function goRequires(text: string): string[] {
  const out: string[] = [];
  let block: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (block) {
      if (line === ')') block = null;
      else if (line) {
        // split always gives at least one part.
        const [first = ''] = line.split(/\s+/);
        out.push(first);
      }
      continue;
    }
    // Neither group is optional, so both are there whenever the line matches.
    const [, directive, arg] = /^(require|tool)\s*(\(|\S+)/.exec(line) ?? [];
    if (directive === undefined || arg === undefined) continue;
    if (arg === '(') block = directive;
    else out.push(arg);
  }
  return out;
}

/** Does go.mod require `module` (or one of its major versions or packages)? */
const goUses = (required: readonly string[], module: string): boolean => required.some((p) => p === module || p.startsWith(`${module}/`));

export function goConfig({ files }: StackFacts): PresetConfig {
  const goMod = files['go.mod'];
  const required = typeof goMod === 'string' ? goRequires(goMod) : [];
  const checks: PresetCheck[] = [{ name: 'vet', cmd: 'go vet ./...' }];
  if (anyFile(files, GOLANGCI_FILES)) checks.push({ name: 'golangci-lint', cmd: 'golangci-lint run' });
  checks.push({ name: 'test', cmd: 'go test ./...' });
  const escalate: string[] = [];
  for (const tool of GO_TOOLS) {
    const used = goUses(required, tool.module) || (tool.file !== undefined && typeof files[tool.file] === 'string') || (tool.files !== undefined && anyFile(files, tool.files));
    if (used) for (const p of tool.paths) if (!escalate.includes(p)) escalate.push(p);
  }
  const out: PresetConfig = {};
  if (escalate.length) out.approval = { escalatePaths: escalate };
  out.checks = checks;
  // go test takes packages, not files, so the regression check runs every package (#467), read from go test -json.
  out.regression = { cmd: 'go test -json ./...', paths: ['**/*_test.go'] };
  return out;
}
