// Part of factory/lib/core.mts: the presets area (#576), whose public names presets/index.mts lists.
// The Ruby on Rails preset: which gems the project uses, and the config it gives.
// Callers import from core.mts, not from here.
import type { PresetCheck, PresetConfig, StackFacts } from './types.mts';

type RailsTool = 'rails' | 'rubocop' | 'rspec' | 'packwerk' | 'strongMigrations';

/** The gems that count as evidence of each tool a Rails project may use, read from Gemfile.lock or else the Gemfile. */
export const RAILS_GEMS: Readonly<Record<RailsTool, readonly string[]>> = {
  rails: ['rails', 'railties'],
  rubocop: ['rubocop', 'rubocop-rails', 'rubocop-rails-omakase'],
  rspec: ['rspec-core', 'rspec-rails'],
  packwerk: ['packwerk'],
  strongMigrations: ['strong_migrations'],
};
/** One uncommented `gem "name"` line of a Gemfile, per gem name. Built from the fixed names above, never from input. */
const GEMFILE_LINES = new Map(Object.values(RAILS_GEMS).flat().map((name) => [name, new RegExp(`^[ \\t]*gem[ \\t]+["']${name}["']`)]));

/**
 * Does the project use one of `names`? When Gemfile.lock is a string only the lock counts: a line of exactly four
 * spaces, the name, a space and `(` is a resolved gem. Otherwise a Gemfile line `gem "name"` counts. Lines split at LF.
 */
export function gemUsed(files: StackFacts['files'], names: readonly string[]): boolean {
  const lock = files['Gemfile.lock'];
  if (typeof lock === 'string') return lock.split('\n').some((line) => names.some((name) => line.startsWith(`    ${name} (`)));
  const gemfile = files.Gemfile;
  if (typeof gemfile !== 'string') return false;
  return gemfile.split('\n').some((line) => names.some((name) => GEMFILE_LINES.get(name)?.test(line) === true));
}

const MIGRATION_DIRS = ['db/migrate/**', 'db/*_migrate/**'];

export function railsConfig({ files, dirs }: StackFacts): PresetConfig {
  const has = (path: string): boolean => typeof files[path] === 'string';
  const uses = (tool: RailsTool): boolean => gemUsed(files, RAILS_GEMS[tool]);
  const checks: PresetCheck[] = [];
  if (uses('rubocop') && has('.rubocop.yml')) checks.push({ name: 'rubocop', cmd: 'bundle exec rubocop' });
  if (uses('packwerk') && has('packwerk.yml')) checks.push({ name: 'packwerk', cmd: 'bundle exec packwerk check' });
  let regression: PresetConfig['regression'] | null = null;
  if (uses('rspec')) {
    checks.push({ name: 'rspec', cmd: 'bundle exec rspec' });
    regression = { cmd: 'bundle exec rspec {files}', paths: ['spec/**/*_spec.rb'] };
  } else if (dirs.includes('test')) {
    checks.push({ name: 'test', cmd: 'bundle exec rails test' });
    regression = { cmd: 'bundle exec rails test {files}', paths: ['test/**/*_test.rb'] };
  }
  const setup = ['bundle install'];
  const out: PresetConfig = {
    approval: { escalatePaths: [...MIGRATION_DIRS, 'db/schema.rb', 'db/*_schema.rb', 'db/structure.sql', 'db/*_structure.sql'] },
    setup,
  };
  if (regression && has('config/database.yml')) setup.push('bundle exec rails db:test:prepare');
  if (checks.length) out.checks = checks;
  if (regression) out.regression = regression;
  if (uses('strongMigrations')) {
    out.slop = { rules: [{ name: 'strong-migrations-bypass', pattern: 'safety_assured', paths: [...MIGRATION_DIRS], message: 'safety_assured turns strong_migrations off for this migration; say why in the pull request', severity: 'flag' }] };
  }
  return out;
}
