// The paths a git restore, checkout, rm or mv names and writes in the work tree.

import type { ShellToken } from "../shell/shell-token.ts";
import { directoryDestinationWrites } from "./directory-destination-writes.ts";
import { literalWord, type OptionSpec, scanOptions } from "./option-scan.ts";

/** A path a git command writes; `top` when it starts at the top of the work
 *  tree instead of the directory git runs in. */
interface GitNamedPath {
  path: string;
  top: boolean;
}

const DIFF_VALUES: OptionSpec["long"] = {
  conflict: [5, "value", "conflict"],
  unified: [3, "value", "U"],
  "inter-hunk-context": [4, "value", "inter-hunk-context"],
  "pathspec-from-file": [13, "value", "pathspec-from-file"],
};
const RESTORE: OptionSpec = {
  valued: "sU",
  long: {
    ...DIFF_VALUES,
    source: [4, "value", "s"],
    staged: [4, "none", "S"],
    worktree: [3, "none", "W"],
  },
};
const CHECKOUT: OptionSpec = {
  valued: "bBU",
  long: {
    ...DIFF_VALUES,
    orphan: [4, "value", "orphan"],
    detach: [3, "none", "d"],
    track: [4, "optional", "t"],
  },
};
const REMOVE: OptionSpec = {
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

export function gitNamedPaths(
  sub: string,
  args: readonly ShellToken[],
): GitNamedPath[] {
  if (sub === "mv")
    return moveTargets(args).map((path) => ({ path, top: false }));
  const pathspecs = PATHSPEC_TARGETS.get(sub)?.(args) ?? [];
  return pathspecs.flatMap((pathspec) => pathspecPath(pathspec) ?? []);
}

/** Git expands a quoted glob in a pathspec itself, so the words keep it. */
function valuesOf(tokens: readonly ShellToken[]): string[] {
  return tokens.map(({ value }) => value);
}

function restoreTargets(args: readonly ShellToken[]): readonly string[] {
  const { operands, seen } = scanOptions(valuesOf(args), RESTORE);
  return seen.has("S") && !seen.has("W") ? [] : operands;
}

/** Without `--` the first operand may be a branch or a path, and is read as
 *  both. Git takes no path with an option that makes or detaches a branch. */
function checkoutTargets(args: readonly ShellToken[]): readonly string[] {
  const words = valuesOf(args);
  const end = words.indexOf("--");
  const { operands, seen } = scanOptions(
    end === -1 ? words : words.slice(0, end),
    CHECKOUT,
  );
  if (["b", "B", "orphan", "d", "t"].some((key) => seen.has(key))) return [];
  return end === -1 ? operands : words.slice(end + 1);
}

function removeTargets(args: readonly ShellToken[]): readonly string[] {
  const { operands, seen } = scanOptions(valuesOf(args), REMOVE);
  const indexOnly = seen.has("cached") && !seen.has("no-cached");
  return indexOnly || isDryRun(seen) ? [] : operands;
}

function isDryRun(seen: ReadonlySet<string>): boolean {
  return seen.has("n") && !seen.has("no-n");
}

/** git mv reads its operands as plain names: no pathspec magic and no glob. */
function moveTargets(args: readonly ShellToken[]): readonly string[] {
  const { operands, seen } = scanOptions(args.map(literalWord), REMOVE);
  if (isDryRun(seen)) return [];
  const move = ["mv", "--", ...operands].map((value) => ({ value }));
  return [...operands, ...directoryDestinationWrites("mv", move)];
}

/** The path a pathspec names, and whether it starts at the top of the work
 *  tree. Undefined when it names none: an exclusion, no path at all, or a
 *  glob from the top, which would match names in any project. */
function pathspecPath(pathspec: string): GitNamedPath | undefined {
  const long = /^:\(([^)]*)\)(.*)$/s.exec(pathspec);
  const short = /^:([/!^]*):?(.*)$/s.exec(pathspec);
  const [, magic = "", path = ""] = long ?? short ?? ["", "", pathspec];
  const words = long === null ? [...magic] : magic.split(",");
  const has = (...names: string[]): boolean =>
    names.some((name) => words.includes(name));
  if (path === "" || has("exclude", "!", "^")) return undefined;
  const top = has("top", "/");
  if (has("literal")) return { path: path.replace(/[*?[\]]/g, "_"), top };
  return top && /[*?[]/.test(path) ? undefined : { path, top };
}
