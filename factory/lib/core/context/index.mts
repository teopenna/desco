// The context area: the context pack, the repo atlas, the gardener, research notes and module prose. Its public interface:
// callers import from core.mts, and core.mts imports from here.
export type { CodeNameKind } from './source-heads.mts';
export { contextPack, contextPackNote, specCodeNames } from './pack.mts';
export type { ContextPack, PackSecret, SpecCodeName, Where } from './pack.mts';
export { atlasHash, atlasModulePaths, atlasStaleness, buildAtlas, refreshAtlas } from './atlas.mts';
export type { Atlas, AtlasBuild, AtlasEntry, AtlasName, AtlasRefresh, AtlasStaleness, AtlasWithheld } from './atlas.mts';
export * from './atlas-render.mts';
export * from './probes-beyond.mts';
export * from './lesson-results.mts';
export * from './gardener.mts';
export { NOTES_LOCK_MAX_MS, NOTES_VERSION, addNote, findNotes, noteFreshness, notesFreshDays, notesText, personalData, readNotes, removeNote, renderNote, renderNoteList, updateNote } from './notes.mts';
export type { NoteChange, NoteFreshness, NotesRead, PersonalDataRule, ResearchNote } from './notes.mts';
export * from './job-notes.mts';
export { atlasProseState, atlasProseText, prosePathShown, readAtlasProse, removeAtlasProse, setAtlasProse } from './prose.mts';
export type { ProseChange, ProseRead, ProseRecord } from './prose.mts';
