// Git invocations: finds the local `git` command in a segment, its subcommand and its positional operands.

import { basename } from "node:path";
import { elementAt } from "../../../utils/element-at.ts";
import { UNRESOLVED_EXPANSION } from "../../analysis/git/git-execution-directory.ts";
import { gitSubcommandIndex } from "../../analysis/git/git-global-options.ts";
import { localExecutableCommand } from "../providers/local-command.ts";

/** Subcommands whose first positional names (or implies) a remote. */
const GIT_REMOTE_COMMANDS = new Set([
  "push",
  "fetch",
  "pull",
  "ls-remote",
  "remote",
]);

function gitSubcommand(
  tokens: string[],
  gitIndex: number,
): { command?: string; index: number } {
  const index = gitSubcommandIndex(tokens, gitIndex);
  const command = tokens[index];
  return command === undefined ? { index } : { command, index };
}

export function positionalAfter(tokens: string[], index: number): string[] {
  const values: string[] = [];
  let afterSeparator = false;
  for (const token of tokens.slice(index + 1)) {
    if (token === "--") {
      afterSeparator = true;
      continue;
    }
    if (!afterSeparator && token.startsWith("-")) continue;
    values.push(token);
  }
  return values;
}

const PLANNED_SUBCOMMANDS: string[] = [
  "add",
  "commit",
  "checkout",
  "restore",
  "reset",
  "clean",
  "switch",
  "rm",
  "merge",
  "rebase",
  "stash",
  ...GIT_REMOTE_COMMANDS,
];

/** A planned Git invocation in one segment: the local `git` command's
 *  tokens and prefix, and its planned subcommand. */
export function plannedInvocation(
  segmentTokens: string[],
):
  | { tokens: string[]; prefix: string[]; subcommand: string; index: number }
  | undefined {
  const local = localExecutableCommand(segmentTokens);
  if (!local || basename(local.tokens[0] ?? "") !== "git") return undefined;
  const { command: subcommand, index } = gitSubcommand(local.tokens, 0);
  if (!subcommand || !PLANNED_SUBCOMMANDS.includes(subcommand))
    return undefined;
  return { tokens: local.tokens, prefix: local.prefix, subcommand, index };
}

/** Options of `checkout` and `restore` that take their value as the next
 *  word. The `--opt=value` form is a single word and needs no skipping.
 *  Other options with a separate value are out of scope. */
const DISCARD_VALUE_OPTIONS = [
  "-s",
  "--source",
  "--conflict",
  "-U",
  "--unified",
  "--inter-hunk-context",
];

/** Marker target for paths read from a file the plan cannot see. */
const PATHSPEC_FROM_FILE_TARGET = "<pathspec-from-file>";

/** Options after which `checkout` creates or detaches a branch rather than
 *  restoring paths. */
const CHECKOUT_BRANCH_OPTIONS = ["-b", "-B", "-d", "--orphan", "--detach"];

/** Git accepts an unambiguous prefix of a long option. True when the word
 *  (before any `=`) is `name` or a prefix of it at least `minimum` long. */
function isLongOption(word: string, name: string, minimum: string): boolean {
  const written = word.split("=", 1)[0] ?? word;
  return name.startsWith(written) && written.startsWith(minimum);
}

/** Nothing in the working tree is overwritten: only the index changes, or a
 *  branch is created or detached. */
function discardsNothing(
  subcommand: "checkout" | "restore",
  options: string[],
): boolean {
  if (subcommand === "checkout")
    return options.some((option) => CHECKOUT_BRANCH_OPTIONS.includes(option));
  const staged = (option: string): boolean =>
    option === "-S" || isLongOption(option, "--staged", "--st");
  const worktree = (option: string): boolean =>
    option === "-W" || isLongOption(option, "--worktree", "--w");
  return options.some(staged) && !options.some(worktree);
}

/** Operands of a command with no `--`. A `checkout` operand may name a
 *  revision, a branch or a path, so each one is reported as a possible target. */
function discardOperands(options: string[]): string[] {
  const operands: string[] = [];
  for (let cursor = 0; cursor < options.length; cursor++) {
    const arg = elementAt(options, cursor, "options");
    if (DISCARD_VALUE_OPTIONS.includes(arg)) cursor++;
    else if (!arg.startsWith("-")) operands.push(arg);
  }
  return operands;
}

/** Whole-repository pathspec: a forced checkout discards every unstaged change. */
const WHOLE_REPOSITORY_TARGET = ":/";

/** True for `--force` (or a prefix git accepts) and for a short-option
 *  cluster that reaches `f` before `b`, `B`, `U` or `t`, which take the rest of the
 *  word as their value. */
function isForce(word: string): boolean {
  if (word.startsWith("--")) return isLongOption(word, "--force", "--f");
  return /^-[^bBUtf-]*f/.test(word);
}

/** The paths a `checkout` or `restore` would overwrite in the working tree.
 *  `args` is the words after the subcommand. */
export function discardedPaths(
  subcommand: "checkout" | "restore",
  args: string[],
): string[] {
  const separator = args.indexOf("--");
  const options = separator >= 0 ? args.slice(0, separator) : args;
  if (discardsNothing(subcommand, options)) return [];
  if (
    options.some((option) =>
      isLongOption(option, "--pathspec-from-file", "--pathspec-fr"),
    )
  )
    return [PATHSPEC_FROM_FILE_TARGET];
  if (separator >= 0) return args.slice(separator + 1);
  const operands = discardOperands(options);
  const forced = subcommand === "checkout" && options.some(isForce);
  return forced ? [...operands, WHOLE_REPOSITORY_TARGET] : operands;
}

const REBASE_VALUE_OPTIONS = [
  "--onto",
  "--exec",
  "-x",
  "--strategy",
  "-s",
  "--strategy-option",
  "-X",
];

/** The single literal base of a rebase, when the range has one. */
export function rebaseBase(
  tokens: string[],
  index: number,
): string | undefined {
  const args = tokens.slice(index + 1);
  const bases: string[] = [];
  for (let cursor = 0; cursor < args.length; cursor++) {
    const arg = elementAt(args, cursor, "args");
    if (REBASE_VALUE_OPTIONS.includes(arg)) cursor++;
    else if (!arg.startsWith("-")) bases.push(arg);
  }
  const [base] = bases;
  if (
    !args.includes("--root") &&
    bases.length === 1 &&
    base !== undefined &&
    !UNRESOLVED_EXPANSION.test(base)
  )
    return base;
  return undefined;
}
