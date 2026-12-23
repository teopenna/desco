// The Node version check every launcher runs before it loads the factory (#519). Plain JavaScript with no imports,
// so any Node that can run ES modules can parse it and print the message.
//
// The factory's typed modules are `.mts` files that Node runs directly by stripping the types, which is on by
// default from Node 22.18.0 (https://nodejs.org/docs/latest-v22.x/api/typescript.html). Node loads every statically
// imported file before it runs any code, so an older Node would fail on a `.mts` file before a check in the same file
// could run: a launcher imports only this file, checks, and then loads the real program with a dynamic import.

/** The oldest Node the factory runs on, as [major, minor]. package.json `engines.node` says the same. */
export const MIN_NODE = [22, 18];

/**
 * Why Node `version` (like process.versions.node, "22.17.1") cannot run the factory, or null when it can.
 * A version that cannot be read is a problem too. Never throws.
 */
export function nodeProblem(version) {
  var m = /^v?(\d+)\.(\d+)/.exec(typeof version === 'string' ? version : '');
  var ok = m !== null && (Number(m[1]) > MIN_NODE[0] || (Number(m[1]) === MIN_NODE[0] && Number(m[2]) >= MIN_NODE[1]));
  if (ok) return null;
  var found = m === null ? 'this Node.js version could not be read' : 'this is Node.js ' + m[1] + '.' + m[2];
  return 'The software factory needs Node.js ' + MIN_NODE[0] + '.' + MIN_NODE[1] + ' or newer, and ' + found + '. '
    + 'It runs its TypeScript files directly, which older versions cannot do. Install a newer Node.js and run the command again.';
}

/** Exits with code 1 and one line on stderr when this Node cannot run the factory; returns otherwise. */
export function requireNode() {
  var problem = nodeProblem(process.versions.node);
  if (problem === null) return;
  console.error(problem);
  process.exit(1);
}
