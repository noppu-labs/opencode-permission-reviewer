// Which commands run git with a variable set or a setting saved that moves the
// work tree.

import { shellBasename } from "../shell/shell-lexer.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import { gitSubcommandOf } from "./git-subcommand-forms.ts";
import type { ParsedCommand } from "./models/capability-types.ts";

const VARIABLE = /\bGIT_(?:DIR|WORK_TREE)\b/;
/** Git reads configuration keys without regard to case. */
const SETTING = /core\.worktree/i;
const OPTION = /--(?:git-dir|work-tree)\b/;
/** Subcommands that save the work tree in the repository, or run commands
 *  that may. */
const MAY_SAVE: ReadonlySet<string> = new Set([
  "config",
  "init",
  "init-db",
  "clone",
  "rebase",
  "bisect",
  "submodule",
  "filter-branch",
]);
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
const BEFORE_A_COMMAND: ReadonlySet<string> = new Set([
  "!",
  "{",
  "if",
  "then",
  "elif",
  "else",
  "while",
  "until",
  "do",
  "time",
]);

function mentions({ raw, value }: ShellToken): boolean {
  return [raw, value].some((text) => VARIABLE.test(text) || SETTING.test(text));
}

/** Whether a segment sets the variable for its own commands, for the whole
 *  line, or not at all. Only a plain `git` command is known to set nothing
 *  through its arguments, and nothing for others through an assignment before
 *  it. Any other mention may be a use, so it counts for the whole line. */
function reachOfMention(
  tokens: readonly ShellToken[],
): "none" | "segment" | "line" {
  if (!tokens.some(mentions)) return "none";
  const head = tokens.findIndex(
    ({ value }) => !BEFORE_A_COMMAND.has(value) && !ASSIGNMENT.test(value),
  );
  if (tokens[head]?.value !== "git") return "line";
  return tokens.slice(0, head).some(mentions) ? "segment" : "none";
}

/** A subcommand written with a variable or a substitution may be any of them. */
function maySave(cmd: ShellToken[]): boolean {
  if (shellBasename(cmd[0]?.value ?? "") !== "git") return false;
  const { sub = "" } = gitSubcommandOf(cmd);
  return MAY_SAVE.has(sub) || /[$`]/.test(sub);
}

/** For each of `parsed.effective`, whether something in the command may move
 *  the work tree its git uses. What a command saves holds for the whole line. */
export function workTreeMoves(
  parsed: ParsedCommand,
): (index: number) => boolean {
  const reaches = parsed.segments.map(({ tokens }) => reachOfMention(tokens));
  const owners = parsed.directories?.effectiveSegments;
  const setFor = (index: number): boolean =>
    owners === undefined
      ? reaches.includes("segment")
      : reaches[owners[index] ?? -1] === "segment";
  const saved = parsed.effective.some(
    (cmd, index) =>
      maySave(cmd) &&
      (setFor(index) ||
        cmd.some((word) => mentions(word) || OPTION.test(word.value))),
  );
  return saved || reaches.includes("line") ? () => true : setFor;
}
