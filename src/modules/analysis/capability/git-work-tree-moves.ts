// Which commands run git with a variable set that moves the work tree.

import type { ShellToken } from "../shell/shell-token.ts";
import type { ParsedCommand } from "./models/capability-types.ts";

const MOVES_WORK_TREE = /GIT_(?:DIR|WORK_TREE)|core\.worktree/i;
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

/** Whether a segment sets the variable for its own commands, for the whole
 *  line, or not at all. Only a plain `git` command other than `git config` is
 *  known to set nothing through its arguments, and nothing for others through
 *  an assignment before it. Any other mention may be a use, so it counts for
 *  the whole line. */
function reachOfMention(
  tokens: readonly ShellToken[],
): "none" | "segment" | "line" {
  const mentions = ({ raw, value }: ShellToken): boolean =>
    MOVES_WORK_TREE.test(raw) || MOVES_WORK_TREE.test(value);
  if (!tokens.some(mentions)) return "none";
  const head = tokens.findIndex(
    ({ value }) => !BEFORE_A_COMMAND.has(value) && !ASSIGNMENT.test(value),
  );
  if (tokens[head]?.value !== "git") return "line";
  if (tokens.slice(0, head).some(mentions)) return "segment";
  return tokens.some(({ value }) => value === "config") ? "line" : "none";
}

/** For each of `parsed.effective`, whether a variable in the command may move
 *  the work tree its git uses. */
export function workTreeMoves(
  parsed: ParsedCommand,
): (index: number) => boolean {
  const reaches = parsed.segments.map(({ tokens }) => reachOfMention(tokens));
  if (reaches.includes("line")) return () => true;
  const owners = parsed.directories?.effectiveSegments;
  if (owners === undefined) return () => reaches.includes("segment");
  return (index: number) => reaches[owners[index] ?? -1] === "segment";
}
