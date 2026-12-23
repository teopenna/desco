// Part of the job program (factory/cli/job.mts): the atlas command (#582). What it decides is a pure function in
// factory/lib/core/commands/context.mts (#588); the command gathers the facts and applies it.
import {
  atlasModulePaths,
  decideAtlasBuild,
  decideAtlasSaved,
  decideAtlasStart,
} from '../../lib/core.mts';
import {
  ROOT,
  errorCode,
  readAtlas,
  saveAtlas,
  trackedFileBytes,
} from '../../lib/env.mts';
import { cfg, fail, say } from './session.mts';
import type { Args } from './args.mts';

/** What saveAtlas did with `text`: 'written' or 'unchanged', or errorCode of the failure. */
function saveAtlasText(text: string): { ok: true; how: string } | { ok: false; code: string } {
  try { return { ok: true, how: saveAtlas(text) }; } catch (e) { return { ok: false, code: errorCode(e) }; }
}

/** `atlas [--full]`: refresh the repo atlas of the main checkout's tracked files in .factory/atlas.json, or rebuild it whole with --full. Touches no job. */
export const atlasCommand: (args: Args) => void = ({ flags }) => {
  const start = decideAtlasStart(cfg, flags.full);
  if (start.kind === 'say') { for (const line of start.lines) say(line); return; }
  let picked: string[] = [];
  const tracked = trackedFileBytes(ROOT, (files) => (picked = atlasModulePaths(files, cfg)));
  // The stored atlas is read only for a refresh, as the decision says.
  const save = decideAtlasBuild(start, { tracked, stored: start.readStored ? readAtlas() : undefined, picked: picked.length, cfg });
  if (save.kind === 'refuse') fail(save.message);
  const report = decideAtlasSaved(save, saveAtlasText(save.text));
  if (report.kind === 'refuse') fail(report.message);
  for (const line of report.lines) say(line);
};
