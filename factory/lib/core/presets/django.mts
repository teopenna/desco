// Part of factory/lib/core.mts: the presets area (#576), whose public names presets/index.mts lists.
// The Django preset: the project's Python packages and installer, and the config it gives.
// Callers import from core.mts, not from here.
import { TOML_KEY, TOML_TABLE, addedDependencies, pep503 } from '../manifests.mts';
import type { PresetCheck, PresetConfig, StackFacts } from './types.mts';

// The Django preset reads TOML and lock files with these, at install time only (never on diff text, so they are not in
// SCAN_PATTERNS). The manifest patterns it reuses (TOML_TABLE, TOML_KEY, addedDependencies) come from manifests.mts.
const PY_PACKAGES = /^\s*\[\s*(?:dev-)?packages\s*\]/;
const LOCKED_PACKAGE = /^name = "([^"]*)"$/;
const RUFF_TABLE = /^\s*\[\s*tool\.ruff\s*[.\]]/;
const PY_LIST_FILES = ['requirements.txt', 'requirements-dev.txt', 'pyproject.toml'];
const PY_LOCKS = ['poetry.lock', 'uv.lock'];

/**
 * The PEP 503 names of every package a Python project's probed root files declare: the gate's manifest reader on the
 * requirements files and pyproject.toml, bare keys of a Pipfile's [packages] and [dev-packages], and `name = "..."` lines
 * of poetry.lock and uv.lock. Any file counts. A Set, so a package named like an Object member is an ordinary name.
 */
export function pythonDependencies(files: StackFacts['files']): Set<string> {
  const names = new Set<string>();
  const textOf = (path: string): string[] | null => {
    const text = files[path];
    return typeof text === 'string' ? text.split(/\r?\n/) : null;
  };
  for (const path of PY_LIST_FILES) {
    const lines = textOf(path);
    if (!lines) continue;
    const added = lines.map((text, i) => ({ n: i + 1, text }));
    for (const { name } of addedDependencies({ path, added, removed: [], context: [] }, files[path])) names.add(pep503(name));
  }
  let inPackages = false;
  for (const line of textOf('Pipfile') ?? []) {
    if (TOML_TABLE.test(line)) inPackages = PY_PACKAGES.test(line);
    else if (inPackages) {
      const key = line.match(TOML_KEY);
      if (key?.[1] !== undefined) names.add(pep503(key[1]));
    }
  }
  for (const path of PY_LOCKS) {
    for (const line of textOf(path) ?? []) {
      const locked = line.match(LOCKED_PACKAGE);
      if (locked?.[1] !== undefined) names.add(pep503(locked[1]));
    }
  }
  return names;
}

/** The installer a Python project's root files show, the first that applies: uv, poetry, pipenv, pip, else null. */
type PyTool = 'uv' | 'poetry' | 'pipenv' | 'pip';

function pythonTool(files: StackFacts['files']): PyTool | null {
  const has = (path: string): boolean => typeof files[path] === 'string';
  if (has('uv.lock')) return 'uv';
  if (has('poetry.lock')) return 'poetry';
  if (has('Pipfile')) return 'pipenv';
  if (has('requirements.txt') || has('requirements-dev.txt')) return 'pip';
  return null;
}

/** Per installer: its setup line (pip's is built from the requirements files there are), its prefix and Django's runner. */
const MANAGE_TEST = 'python manage.py test --noinput';
interface PyToolLines {
  setup: (files: StackFacts['files']) => string;
  run: string;
  manage: string;
}
const PY_TOOLS: Readonly<Record<PyTool, PyToolLines>> = Object.freeze({
  uv: { setup: () => 'uv sync --locked', run: 'uv run --locked ', manage: `uv run --locked ${MANAGE_TEST}` },
  poetry: { setup: () => 'poetry install --no-root', run: 'poetry run ', manage: `poetry run ${MANAGE_TEST}` },
  pipenv: { setup: () => 'pipenv sync --dev', run: 'pipenv run ', manage: `pipenv run ${MANAGE_TEST}` },
  pip: {
    setup: (files) => ['python -m pip install', ...['requirements.txt', 'requirements-dev.txt'].filter((p) => typeof files[p] === 'string').map((p) => `-r ${p}`)].join(' '),
    run: 'python -m ',
    manage: MANAGE_TEST,
  },
});
const NO_PY_TOOL = { run: 'python -m ', manage: MANAGE_TEST };

const DJANGO_MIGRATIONS = ['**/migrations/*.py'];
const DJANGO_RULES = [
  { name: 'django-migration-raw-sql', pattern: '\\bRunSQL\\(', message: "RunSQL runs raw SQL that Django's migration state does not see and cannot reverse without reverse_sql; say in the pull request why the ORM operations would not do" },
  { name: 'django-migration-non-atomic', pattern: '\\batomic\\s*=\\s*False\\b', message: 'atomic = False runs this migration or step outside a transaction, so a failure part-way leaves the database half-migrated; say in the pull request why it needs to' },
  { name: 'django-migration-state-split', pattern: '\\bSeparateDatabaseAndState\\(', message: "SeparateDatabaseAndState changes the database and Django's model state separately, so the two can drift apart; say in the pull request how they were checked to match" },
];

const PYTEST_REPORT = '.factory/pytest-junit.xml';
const PYTEST_REGRESSION_REPORT = '.factory/regression-junit.xml';

export function djangoConfig({ files }: StackFacts): PresetConfig {
  const deps = pythonDependencies(files);
  const tool = pythonTool(files);
  const { run, manage } = tool ? PY_TOOLS[tool] : NO_PY_TOOL;
  const pyproject = files['pyproject.toml'];
  const ruffConfigured = typeof files['ruff.toml'] === 'string' || typeof files['.ruff.toml'] === 'string'
    || (typeof pyproject === 'string' && pyproject.split(/\r?\n/).some((line) => RUFF_TABLE.test(line)));
  const pytest = deps.has('pytest') || deps.has('pytest-django');
  const checks: PresetCheck[] = [];
  if (deps.has('ruff')) checks.push({ name: 'ruff', cmd: `${run}ruff check` });
  else if (ruffConfigured) checks.push({ name: 'ruff', cmd: 'ruff check' });
  // pytest writes JUnit XML into .factory/, which the installer's .gitignore lines leave out of git, so the gate can
  // read which tests ran (the check's and the regression check's `results`).
  checks.push(pytest ? { name: 'pytest', cmd: `${run}pytest --junitxml=${PYTEST_REPORT}`, results: PYTEST_REPORT } : { name: 'test', cmd: manage });
  const out: PresetConfig = {};
  if (tool) out.setup = [PY_TOOLS[tool].setup(files)];
  out.checks = checks;
  if (pytest) out.regression = { cmd: `${run}pytest {files} --junitxml=${PYTEST_REGRESSION_REPORT}`, paths: ['**/test_*.py', '**/*_test.py', '**/tests.py'], results: PYTEST_REGRESSION_REPORT };
  out.slop = { rules: DJANGO_RULES.map((rule) => ({ name: rule.name, pattern: rule.pattern, paths: [...DJANGO_MIGRATIONS], message: rule.message, severity: 'flag' })) };
  return out;
}
