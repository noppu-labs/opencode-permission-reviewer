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
): boolean {
  for (let k = 1; k < want.length; k++) {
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

/** The parts of a path, and without the empty and `.` ones when it has some
 *  after its first part: those name nothing. */
function readings(path: string): readonly (readonly string[])[] {
  const parts = path.split("/");
  const named = parts.filter(
    (part, index) => index === 0 || (part !== "" && part !== "."),
  );
  return named.length === parts.length ? [parts] : [parts, named];
}

const SPLIT = /[\s;|&<>=()`]+/;

/** The relative paths written out in the text of a substitution, as in
 *  `$(cd ~; echo .c?nfig/opencode/x)`. A name without a `/` counts only when
 *  the text changes directory. Words that start at the root, the home directory
 *  or a variable are checked elsewhere. */
function relativePaths(body: string): (readonly string[])[] {
  const words = body.split(SPLIT);
  const least = words.some((word) => /^(?:cd|pushd)$/.test(word)) ? 1 : 2;
  return words
    .flatMap((word) => readings(word.replace(LEADING_STEPS, "")))
    .map((path) => path.slice(path.lastIndexOf("..") + 1))
    .filter(
      (path) => path.length >= least && /^[^$~]*[\w.]/.test(path[0] ?? ""),
    );
}

/** The paths that a word of the text of a substitution makes with what follows
 *  the substitution, as in `$(echo ~/)AGENTS.md`. The end of a substitution
 *  inside it may cut the path as well. */
function joinedPaths(body: string, after: string): (readonly string[])[] {
  if (after === "") return [];
  const words = new Set([
    ...body.split(SPLIT),
    ...body.replace(/[)`]/g, "").split(SPLIT),
  ]);
  words.delete("");
  return [...words].flatMap((word) => readings(`${word}${after}`));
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
 *  checked too. */
export function leadReaches(
  word: string,
  directories: readonly string[],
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
  const written = relativePaths(body);
  const leading = [...readings(`$x${after}`), ...joinedPaths(body, after)];
  return wants.some(
    (want) =>
      written.some((path) => tailReaches(path, want, CLOSED)) ||
      leading.some((path) => restReaches(path, want)),
  );
}
