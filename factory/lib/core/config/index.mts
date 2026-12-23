// The config area of factory/lib/core.mts (#578): the stages, risks, surfaces and job types, the default config and its
// merge, the tracker and code host choice, the contracts mode, and the headless orchestrator's settings. Its public
// interface: exactly the names the single config.mts exported. Callers import from core.mts, not from here.
export * from './vocabulary.mts';
export * from './defaults.mts';
export * from './hosts.mts';
export * from './contracts-mode.mts';
export * from './runner-settings.mts';
export * from './merge.mts';
