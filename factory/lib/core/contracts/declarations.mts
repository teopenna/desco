// Part of factory/lib/core.mts, split by area: the contracts area, whose index.mts lists its public names. Callers import from core.mts, not from here.

/** A declaration's kind: a function or method, or a type that needs its own block. */
export type DeclKind = 'function' | 'class';

/** A doc comment's first and last line, 0-based. */
export interface Span {
  start: number;
  end: number;
}

/** A declaration a contract is required on; see jsDeclarations. `top` is the first decorator line above a Python definition. */
export interface Declaration {
  kind: DeclKind;
  name: string;
  first: number;
  last: number;
  doc: Span | null;
  params: boolean;
  ownLineOnly: boolean;
  top?: number;
}

/** A language's reader: the declarations it finds in a file's lines. */
export type Reader = (lines: string[]) => Declaration[];
