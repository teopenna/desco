// Part of factory/lib/core.mts: the presets area (#576), whose public names presets/index.mts lists.
// The Java preset: Maven or Gradle, Flyway or Liquibase, and the config it gives.
// Callers import from core.mts, not from here.
import type { PresetConfig, StackFacts } from './types.mts';

// ------------------------------------------------ Java (#371): Maven or Gradle, with Flyway or Liquibase

export const MAVEN_FILES = ['pom.xml'];
export const GRADLE_FILES = ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'];
// The build files a Java project names its dependencies and plugins in, the version catalog among them.
export const JAVA_BUILD_FILES = [...MAVEN_FILES, ...GRADLE_FILES, 'gradle/libs.versions.toml'];
// Both tools publish under these group ids (org.flywaydb:flyway-core, org.liquibase:liquibase-core) and plugin ids
// (org.flywaydb.flyway, org.liquibase.gradle), so a build that uses either names it, in Maven or Gradle syntax.
const FLYWAY = 'org.flywaydb';
const LIQUIBASE = 'org.liquibase';
// Flyway's default location is classpath:db/migration (singular), which the default **/migrations/** does not match;
// Liquibase changelogs live under db/changelog by convention. The **/ form covers each module of a multi-module build.
const FLYWAY_PATHS = ['src/main/resources/db/migration/**', '**/db/migration/**'];
const LIQUIBASE_PATHS = ['src/main/resources/db/changelog/**', '**/db/changelog/**'];

export const anyFile = (files: StackFacts['files'], paths: readonly string[]): boolean => paths.some((p) => typeof files[p] === 'string');

/**
 * The build tool of a Java project: `maven` or `gradle`, or null. When a project has both builds at its root, the one
 * whose wrapper is there wins; with both wrappers or neither, the factory cannot tell which one the team runs, and
 * names no tool, so the preset sets no check.
 */
function javaTool(files: StackFacts['files']): 'maven' | 'gradle' | null {
  const maven = anyFile(files, MAVEN_FILES);
  const gradle = anyFile(files, GRADLE_FILES);
  if (maven !== gradle) return maven ? 'maven' : 'gradle';
  if (!maven) return null;
  const mvnw = typeof files.mvnw === 'string';
  const gradlew = typeof files.gradlew === 'string';
  return mvnw === gradlew ? null : mvnw ? 'maven' : 'gradle';
}

/** Does any build file name `group` (a dependency or plugin id)? */
const javaUses = (files: StackFacts['files'], group: string): boolean => JAVA_BUILD_FILES.some((p) => {
  const text = files[p];
  return typeof text === 'string' && text.includes(group);
});

export function javaConfig({ files }: StackFacts): PresetConfig {
  const escalate = [...(javaUses(files, FLYWAY) ? FLYWAY_PATHS : []), ...(javaUses(files, LIQUIBASE) ? LIQUIBASE_PATHS : [])];
  const out: PresetConfig = {};
  if (escalate.length) out.approval = { escalatePaths: escalate };
  const tool = javaTool(files);
  if (!tool) return out;
  // The wrapper pins the version the project builds with, so it wins over a tool on PATH. `test` runs the unit tests
  // without the packaging and integration-test phases `verify` adds; -B keeps Maven's log free of progress bars.
  const cmd = tool === 'gradle'
    ? (typeof files.gradlew === 'string' ? './gradlew test' : 'gradle test')
    : (typeof files.mvnw === 'string' ? './mvnw -B test' : 'mvn -B test');
  out.checks = [{ name: 'test', cmd }];
  // Neither build takes a list of files, so the regression check runs the whole suite (#467), read from the JUnit XML
  // the build writes by default: Surefire's target/surefire-reports, Gradle's build/test-results/test.
  out.regression = { cmd, paths: ['**/src/test/**'], results: tool === 'maven' ? 'target/surefire-reports' : 'build/test-results/test' };
  return out;
}
