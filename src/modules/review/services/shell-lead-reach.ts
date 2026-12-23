// Whether a word that starts with a variable, a substitution, a brace group or `~name` can name a path the text shows only in part.

import { fold } from "./shell-pattern-segments.ts";
import {
  afterReaches,
  CommandText,
  restReaches,
  WrittenPaths,
} from "./shell-written-paths.ts";

/** The length of the closed `$(…)` or backtick group at the start of `word`,
 *  or 0. Closing is counted as when the text is cut into words. One with
 *  `$((` in it counts as open, as a shell may run that as a subshell. */
function leadingGroup(word: string): number {
  if (word.includes("$((")) return 0;
  if (word.startsWith("`")) return word.indexOf("`", 1) + 1;
  let open = 0;
  for (let i = 0; word.startsWith("$(") && i < word.length; i++) {
    if (word.startsWith("$(", i)) open++;
    else if (word[i] === ")") open--;
    if (open === 0) return i + 1;
  }
  return 0;
}

/** Characters of a body times those after it that are joined; past that the
 *  word counts as reaching. */
const MAX_JOINED = 200_000;
/** A `(` where a command can start. Its `)` ends the group too early. The one of
 *  a call, as in `require('./a.json')`, does not count. */
const OTHER_GROUP = /[^$\w]\(|\b(?:then|do|else|elif|if|while|until|time|in)\(/;
const NO_COMMAND = new CommandText("");

/** Whether a relative word whose first segment is a variable, substitution,
 *  brace group or `~name` can name one of `directories` or something below it.
 *  A substitution at the start stands for one part of the path, whatever is
 *  written in it. A path written out in it, or that goes on after its end, is
 *  checked too, in the whole `command` when the end of the substitution is not
 *  clear. */
export function leadReaches(
  word: string,
  directories: readonly string[],
  command: CommandText = NO_COMMAND,
): boolean {
  const folded = fold(word);
  if (!/^[$`{~]/.test(folded)) return false;
  const parts = folded.split("/");
  const wants = directories
    .map((directory) => fold(directory).split("/"))
    .filter((want) => restReaches(parts, want));
  const group = leadingGroup(folded);
  if (wants.length === 0 || group === 0) return wants.length > 0;
  const body = folded.slice(0, group);
  const after = folded.slice(group);
  if (body.length * after.length > MAX_JOINED) return true;
  const moves = command.moves || new CommandText(body).moves;
  const written = new WrittenPaths(body, after, {
    moves,
    gluesStart: command.gluesStart,
  });
  const isUnclear = command.isUnclear || OTHER_GROUP.test(body);
  return wants.some(
    (want) =>
      afterReaches(after, want) ||
      written.reach(want) ||
      (isUnclear && command.reach(want)),
  );
}
