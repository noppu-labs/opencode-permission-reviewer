// Whether a word that starts with a variable, a substitution, a brace group or `~name` can name a path the text shows only in part.

import {
  advance,
  CLOSED,
  fold,
  matchesFrom,
} from "./shell-pattern-segments.ts";

function tailReaches(
  rest: readonly string[],
  want: readonly string[],
  state: typeof CLOSED,
  least = 1,
): boolean {
  for (let k = 1; k <= want.length - least; k++) {
    if (matchesFrom(rest, want.slice(k), state)) return true;
  }
  return false;
}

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

const LEADING_STEPS = /^(?:\.\.?\/+)+/;
/** Characters of a body times those after it that are joined; past that the
 *  word counts as reaching. */
const MAX_JOINED = 200_000;

const isNamed = (part: string): boolean => part !== "" && part !== ".";

/** `parts` without each name that a `..` step takes back, and without the step.
 *  The first `kept` parts stay. */
function withoutSteps(parts: readonly string[], kept: number): string[] {
  const left = parts.slice(0, kept);
  for (const part of parts.slice(kept)) {
    if (part !== "..") left.push(part);
    else if (left.length > kept) left.pop();
  }
  return left;
}

/** The ways to read `path`: as written, without the empty and `.` parts, which
 *  name nothing, and with its `..` steps taken. The first `kept` parts stay as
 *  they are. */
function readings(path: string, kept: number): readonly (readonly string[])[] {
  const parts = path.split("/");
  const named = parts.filter((part, index) => index < kept || isNamed(part));
  const found = [parts];
  if (named.length < parts.length) found.push(named);
  if (named.includes("..")) found.push(withoutSteps(named, kept));
  return found;
}

const SPLIT = /[\s;|&<>=()`]+/;
const MOVE = /(?:^|[\s;|&({`])(?:cd|chdir|pushd)(?![^\s;|&)`])/;

/** Whether a command, given without its quotes, changes directory. */
export const changesDirectory = (text: string): boolean => MOVE.test(text);

/** The words of the text of a substitution. One that goes on after the end of
 *  an inner substitution is given in pieces and as a whole. */
function wordsOf(body: string): ReadonlySet<string> {
  const words = new Set([
    ...body.split(SPLIT),
    ...body.replace(/[)`]/g, "").split(SPLIT),
  ]);
  words.delete("");
  return words;
}

/** Whether `path` is the end of `want` when its first part is only the end of a
 *  name. The rest of the name may stand before the substitution, as in
 *  `.c$(echo $(echo ?nfig/opencode/x))`. The next part has to fit too: one
 *  short name alone fits too much. */
function cutStartReaches(
  [first = "", ...rest]: readonly string[],
  want: readonly string[],
): boolean {
  if (rest.length === 0 || /[{}$`()|]/.test(first)) return false;
  return tailReaches([`*${first}`, ...rest], want, CLOSED, 2);
}

/** The relative paths among `words`, which come from a substitution, as in
 *  `$(cd ~; echo .c?nfig/opencode/x)`, each also from its last `..` step on. A
 *  name without a `/` counts only when the command changes directory. Words that start at the root, the home directory
 *  or a variable are checked elsewhere. */
function relativePaths(
  words: readonly string[],
  moves: boolean,
): (readonly string[])[] {
  const least = moves ? 1 : 2;
  return words
    .flatMap((word) =>
      readings(word.replace(LEADING_STEPS, ""), word.startsWith("/") ? 1 : 0),
    )
    .flatMap((path) => [path, path.slice(path.lastIndexOf("..") + 1)])
    .filter(
      (path) => path.length >= least && /^[^$~]*[\w.]/.test(path[0] ?? ""),
    );
}

/** Whether the segments after the first, which stands for any leading part of
 *  `want` short of the whole of it, can be the rest of `want`. After a `..`
 *  step the lead can stand anywhere, so the part after the last `..` is tried
 *  the same way. */
function restReaches(
  [first = "", ...rest]: readonly string[],
  want: readonly string[],
): boolean {
  if (rest.length === 0) return false;
  if (tailReaches(rest, want, advance(CLOSED, first))) return true;
  const up = rest.lastIndexOf("..");
  if (up === -1) return false;
  const state = [first, ...rest.slice(0, up + 1)].reduce(
    (current, segment) => advance(current, segment),
    CLOSED,
  );
  return tailReaches(rest.slice(up + 1), want, state);
}

/** Whether a relative word whose first segment is a variable, substitution,
 *  brace group or `~name` can name one of `directories` or something below it.
 *  A substitution at the start stands for one part of the path, whatever is
 *  written in it. A path written out in it, or that goes on after its end, is
 *  checked too. `moves` is set when the command changes directory. */
export function leadReaches(
  word: string,
  directories: readonly string[],
  moves = false,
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
  const words = [...wordsOf(body)];
  // A path may be cut by the end of the substitution: `$(echo ~/)AGENTS.md`.
  const joined = after === "" ? [] : words.map((one) => `${one}${after}`);
  const isMoved = moves || changesDirectory(body);
  const written = relativePaths([...words, ...joined], isMoved);
  const leading = [`$x${after}`, ...joined].flatMap((one) => readings(one, 1));
  return wants.some(
    (want) =>
      written.some(
        (path) =>
          tailReaches(path, want, CLOSED) ||
          (isMoved && cutStartReaches(path, want)),
      ) || leading.some((path) => restReaches(path, want)),
  );
}
