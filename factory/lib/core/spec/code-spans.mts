// Part of factory/lib/core.mts, split by area. Callers import from core.mts, not from here.

/** An inline code span as codeSpans reads it: where its opening run starts, where its closing run ends, and the text between. */
export interface CodeSpan {
  start: number;
  end: number;
  body: string;
}

/** A line's inline code spans by CommonMark's rule: a closer is a backtick run of exactly the opener's length. */
export function codeSpans(line: string): CodeSpan[] {
  const spans: CodeSpan[] = [];
  const runs = /`+/g;
  for (let m = runs.exec(line); m; m = runs.exec(line)) {
    const closer = new RegExp(`(?<!\`)\`{${m[0].length}}(?!\`)`, 'g');
    closer.lastIndex = m.index + m[0].length;
    const c = closer.exec(line);
    if (!c) continue;
    const span = { start: m.index, end: c.index + c[0].length, body: line.slice(m.index + m[0].length, c.index) };
    spans.push(span);
    runs.lastIndex = span.end;
  }
  return spans;
}

/**
 * The bodies codeSpans gives for `line`, in the same order, in linear time: each backtick run looks up the next run
 * of its length through a forward-only pointer per length, where codeSpans scans the rest of the line per run.
 */
export function spanBodies(line: string): string[] {
  const runs = [...line.matchAll(/`+/g)].map((m) => ({ at: m.index, end: m.index + m[0].length }));
  const byLength = new Map<number, { list: number[]; next: number }>();
  runs.forEach((r, i) => {
    const length = r.end - r.at;
    let same = byLength.get(length);
    if (!same) byLength.set(length, same = { list: [], next: 0 });
    same.list.push(i);
  });
  const bodies: string[] = [];
  for (let i = 0; i < runs.length;) {
    const run = runs[i];
    const same = run && byLength.get(run.end - run.at);
    if (!run || !same) break; // every run has its length's entry
    while (same.next < same.list.length && (same.list[same.next] ?? i) <= i) same.next++;
    const closer = same.list[same.next];
    const closing = closer === undefined ? undefined : runs[closer];
    if (closer === undefined || !closing) { i++; continue; }
    bodies.push(line.slice(run.end, closing.at));
    i = closer + 1;
  }
  return bodies;
}
