// Part of factory/lib/core.mts: the presets area (#576), whose public names presets/index.mts lists.
// The built-in stack presets, assembled from each stack's file, and the probe paths and limits they share.
// Callers import from core.mts, not from here.
import { djangoConfig, pythonDependencies } from './django.mts';
import { DOTNET_ROOT_GLOBS, dotnetConfig, dotnetProjects, dotnetRoot } from './dotnet.mts';
import { GO_MODULE, GOLANGCI_FILES, SQLC_FILES, goConfig } from './go.mts';
import { GRADLE_FILES, JAVA_BUILD_FILES, MAVEN_FILES, anyFile, javaConfig } from './java.mts';
import { RAILS_GEMS, gemUsed, railsConfig } from './rails.mts';
import type { StackFacts, StackPresetDef } from './types.mts';

/** The stack presets a new install chooses from: { id, name, note, probes, rootGlobs?, follow?, detect(facts), config(facts) }. */
export const STACK_PRESETS: readonly Readonly<StackPresetDef>[] = Object.freeze([
  Object.freeze({
    id: 'rails',
    name: 'Ruby on Rails',
    note: "Its commands run through bundle exec, so each job's worktree needs Ruby and Bundler, and the test checks need the database config/database.yml names to be reachable from it.",
    probes: Object.freeze(['Gemfile', 'Gemfile.lock', 'config/application.rb', 'config/database.yml', '.rubocop.yml', 'packwerk.yml', 'test']),
    detect: ({ files }: StackFacts): boolean => typeof files['config/application.rb'] === 'string' && gemUsed(files, RAILS_GEMS.rails),
    config: railsConfig,
  }),
  Object.freeze({
    id: 'django',
    name: 'Django',
    note: "Its commands run through the project's installer (uv, Poetry, Pipenv or pip), so each job's worktree needs Python and that installer, and the test checks need the database the Django settings name to be reachable from it, where the test runner creates its test database. With pip the setup installs into whichever Python is active, so run the factory inside a virtual environment.",
    probes: Object.freeze(['manage.py', 'pyproject.toml', 'requirements.txt', 'requirements-dev.txt', 'Pipfile', 'poetry.lock', 'uv.lock', 'ruff.toml', '.ruff.toml']),
    detect: ({ files }: StackFacts): boolean => typeof files['manage.py'] === 'string' && pythonDependencies(files).has('django'),
    config: djangoConfig,
  }),
  Object.freeze({
    id: 'dotnet',
    name: '.NET',
    note: "Its commands run through the dotnet CLI, so each job's worktree needs the .NET SDK (the version global.json pins, when the project has one) and access to the NuGet feeds the project restores from, and integration tests need the databases or other services they use to be reachable from it.",
    probes: Object.freeze(['global.json', 'Directory.Packages.props', 'Directory.Build.props', 'ProjectSettings/ProjectVersion.txt']),
    rootGlobs: DOTNET_ROOT_GLOBS,
    follow: dotnetProjects,
    detect: ({ files }: StackFacts): boolean => typeof files['ProjectSettings/ProjectVersion.txt'] !== 'string' && dotnetRoot(files).some((r) => r.kind !== 'other'),
    config: dotnetConfig,
  }),
  Object.freeze({
    id: 'java',
    name: 'Java',
    note: "Its check runs the project's own Maven or Gradle build, so each job's worktree needs a JDK, network access the first time it downloads the dependencies, and any database the tests use reachable from it.",
    probes: Object.freeze([...JAVA_BUILD_FILES, 'mvnw', 'gradlew']),
    detect: ({ files }: StackFacts): boolean => anyFile(files, [...MAVEN_FILES, ...GRADLE_FILES]),
    config: javaConfig,
  }),
  Object.freeze({
    id: 'go',
    name: 'Go',
    note: "Its checks run the Go toolchain, so each job's worktree needs the Go version go.mod names (or a toolchain allowed to download it), network access the first time it downloads the modules, golangci-lint when the lint check is set, and any database the tests use reachable from it.",
    probes: Object.freeze(['go.mod', ...GOLANGCI_FILES, ...SQLC_FILES, 'atlas.hcl']),
    detect: ({ files }: StackFacts): boolean => {
      const goMod = files['go.mod'];
      return typeof goMod === 'string' && goMod.split('\n').some((line) => GO_MODULE.test(line.trim()));
    },
    config: goConfig,
  }),
]);
/** Every literal probe path, in first-seen order: the first paths stackReads names, and the only ones that may be directories. */
export const STACK_PROBES: readonly string[] = Object.freeze([...new Set(STACK_PRESETS.flatMap((p) => p.probes))]);
/** Every preset's root file-name globs, in first-seen order. */
export const STACK_ROOT_GLOBS: readonly string[] = Object.freeze([...new Set(STACK_PRESETS.flatMap((p) => p.rootGlobs ?? []))]);
/** How many root files the presets' rootGlobs may add to StackFacts. */
export const STACK_ROOT_MAX = 32;
/** How many paths the presets' follow may add to StackFacts, over all presets. */
export const STACK_FOLLOW_MAX = 64;
