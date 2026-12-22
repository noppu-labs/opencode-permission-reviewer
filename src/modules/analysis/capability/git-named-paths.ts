// The paths a git restore, checkout, rm or mv names and writes in the work tree.

import type { ShellToken } from "../shell/shell-token.ts";
import { directoryDestinationWrites } from "./directory-destination-writes.ts";
import { longOption } from "./getopt-long-option.ts";
import {
  type GitNamedPath,
  literalPath,
  pathspecPath,
} from "./git-pathspec.ts";
import { literalWord, type OptionSpec, scanOptions } from "./option-scan.ts";

const RESTORE_AND_CHECKOUT_VALUES: OptionSpec["long"] = {
  conflict: [5, "value", "conflict"],
  unified: [3, "value", "U"],
  "inter-hunk-context": [4, "value", "inter-hunk-context"],
  "pathspec-from-file": [13, "value", "pathspec-from-file"],
};
const RESTORE: OptionSpec = {
  valued: "sU",
  long: {
    ...RESTORE_AND_CHECKOUT_VALUES,
    source: [4, "value", "s"],
    staged: [4, "none", "S"],
    worktree: [3, "none", "W"],
  },
};
const CHECKOUT: OptionSpec = {
  valued: "bBU",
  long: {
    ...RESTORE_AND_CHECKOUT_VALUES,
    orphan: [4, "value", "orphan"],
    detach: [3, "none", "d"],
    track: [4, "optional", "t"],
  },
};
const REMOVE_AND_MOVE: OptionSpec = {
  valued: "",
  long: {
    "pathspec-from-file": [13, "value", "pathspec-from-file"],
    cached: [3, "none", "cached"],
    "dry-run": [3, "none", "n"],
    "no-cached": [6, "none", "no-cached"],
    "no-dry-run": [6, "none", "no-n"],
  },
};
const PATHSPEC_TARGETS: ReadonlyMap<
  string,
  (args: readonly ShellToken[]) => readonly string[]
> = new Map([
  ["restore", restoreTargets],
  ["checkout", checkoutTargets],
  ["rm", removeTargets],
]);

/** The paths `cmd` names, whose subcommand `sub` sits at `index`. */
export function gitNamedPaths(
  sub: string,
  cmd: readonly ShellToken[],
  index: number,
): GitNamedPath[] {
  const args = cmd.slice(index + 1);
  if (sub === "mv")
    return moveTargets(args).map((path) => ({ path, top: false }));
  const pathspecs = PATHSPEC_TARGETS.get(sub)?.(args) ?? [];
  if (literalPathspecs(valuesOf(cmd.slice(0, index))))
    return pathspecs.map((path) => ({ path: literalPath(path), top: false }));
  return pathspecs.flatMap((pathspec) => pathspecPath(pathspec) ?? []);
}

function literalPathspecs(globals: readonly string[]): boolean {
  return (
    globals.lastIndexOf("--literal-pathspecs") >
    globals.lastIndexOf("--no-literal-pathspecs")
  );
}

/** Git expands a quoted glob in a pathspec itself, so the words keep it. */
function valuesOf(tokens: readonly ShellToken[]): string[] {
  return tokens.map(({ value }) => value);
}

/** `scanOptions` for git, where every word after `--end-of-options` is an
 *  operand, `--` too. */
function scanGitOptions(
  words: readonly string[],
  spec: OptionSpec,
): { operands: string[]; seen: ReadonlySet<string> } {
  const end = words.findIndex(
    (word) => word === "--" || word === "--end-of-options",
  );
  if (words[end] !== "--end-of-options") return scanOptions(words, spec);
  const { operands, seen } = scanOptions(words.slice(0, end), spec);
  return { operands: [...operands, ...words.slice(end + 1)], seen };
}

function restoreTargets(args: readonly ShellToken[]): readonly string[] {
  const { operands, seen } = scanGitOptions(valuesOf(args), RESTORE);
  return seen.has("S") && !seen.has("W") ? [] : operands;
}

/** Without `--` the first operand may be a branch or a path, and is read as
 *  both. Git takes no path with an option that makes or detaches a branch. */
function checkoutTargets(args: readonly ShellToken[]): readonly string[] {
  const words = valuesOf(args);
  const end = words.indexOf("--");
  const before = end === -1 ? words : words.slice(0, end);
  const { operands, seen } = scanGitOptions(before, CHECKOUT);
  if (
    ["b", "B", "t"].some((key) => seen.has(key)) ||
    staysOn(before, "orphan", "--no-orphan", 7) ||
    staysOn(before, "d", "--no-detach", 6)
  )
    return [];
  return end === -1 ? operands : words.slice(end + 1);
}

/** Whether checkout option `key` is on after the last word that negates it. */
function staysOn(
  words: readonly string[],
  key: string,
  negation: string,
  minimum: number,
): boolean {
  const off = words
    .map((word) => longOption(word, negation, minimum) !== undefined)
    .lastIndexOf(true);
  return scanGitOptions(words.slice(off + 1), CHECKOUT).seen.has(key);
}

function removeTargets(args: readonly ShellToken[]): readonly string[] {
  const { operands, seen } = scanGitOptions(valuesOf(args), REMOVE_AND_MOVE);
  const indexOnly = seen.has("cached") && !seen.has("no-cached");
  return indexOnly || isDryRun(seen) ? [] : operands;
}

function isDryRun(seen: ReadonlySet<string>): boolean {
  return seen.has("n") && !seen.has("no-n");
}

/** git mv reads its operands as plain names: no pathspec magic and no glob. */
function moveTargets(args: readonly ShellToken[]): readonly string[] {
  const { operands, seen } = scanGitOptions(
    args.map(literalWord),
    REMOVE_AND_MOVE,
  );
  if (isDryRun(seen)) return [];
  const move = ["mv", "--", ...operands].map((value) => ({ value }));
  return [...operands, ...directoryDestinationWrites("mv", move)];
}
