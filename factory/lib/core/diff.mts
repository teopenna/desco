// A unified diff read into its files, lines and hunks. A leaf: it imports nothing, so every check that reads a diff
// can be typed without the gate.

/** One line of a diff: its text without the leading sign, and its line number (new file for added and context, old file for removed). */
export interface DiffLine {
  n: number;
  text: string;
}

/** One hunk header's positions; a count left out of the header is 1. */
export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
}

/** One file of a diff. `isNew` is true when a hunk starts at `-0,0`. */
export interface DiffFile {
  path: string;
  added: DiffLine[];
  removed: DiffLine[];
  context: DiffLine[];
  isNew: boolean;
  hunks: DiffHunk[];
}

/**
 * Splits a unified diff into per-file added, removed and context lines and hunk positions (a count left out of a hunk
 * header means 1). An added or context line's `n` is its new-file line, a removed line's `n` its old-file line; an `@@` line that does
 * not match the header pattern starts both at 1. A file deleted outright (`+++ /dev/null`) is left out.
 */
export function parseDiff(diff: unknown): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  let newLine = 0;
  let oldLine = 0;
  let inHeader = false;
  for (const line of String(diff || '').split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) { cur = null; inHeader = true; continue; }
    if (inHeader && line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      cur = p === '/dev/null' ? null : { path: p.replace(/^b\//, ''), added: [], removed: [], context: [], isNew: false, hunks: [] };
      if (cur) files.push(cur);
      continue;
    }
    if (inHeader && !line.startsWith('@@')) continue;
    if (!cur) continue;
    if (line.startsWith('@@')) {
      inHeader = false;
      const h = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (h) cur.hunks.push({ oldStart: Number(h[1]), oldLines: Number(h[2] ?? 1), newStart: Number(h[3]), newLines: Number(h[4] ?? 1) });
      const m = line.match(/\+(\d+)/);
      newLine = m ? Number(m[1]) : 1;
      oldLine = h ? Number(h[1]) : 1;
      if (/^@@ -0,0 /.test(line)) cur.isNew = true;
      continue;
    }
    if (line.startsWith('+')) { cur.added.push({ n: newLine, text: line.slice(1) }); newLine++; }
    else if (line.startsWith('-')) { cur.removed.push({ n: oldLine, text: line.slice(1) }); oldLine++; }
    else if (!line.startsWith('\\')) {
      if (line.startsWith(' ')) cur.context.push({ n: newLine, text: line.slice(1) });
      newLine++; oldLine++;
    }
  }
  return files;
}
