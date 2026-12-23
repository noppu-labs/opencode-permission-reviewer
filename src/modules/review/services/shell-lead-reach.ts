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

/** Whether a relative path written out in the text of a substitution is the
 *  end of `want`, as in `$(cd ~; echo .c?nfig/opencode/x)`. A name without a
 *  `/` counts only when the text changes directory. Words that start at the
 *  root, the home directory or a variable are checked elsewhere. */
function bodyReaches(body: string, want: readonly string[]): boolean {
  const words = body.split(/[\s;|&<>=()`]+/);
  const least = words.some((word) => /^(?:cd|pushd)$/.test(word)) ? 1 : 2;
  return words
    .flatMap((word) => readings(word.replace(LEADING_STEPS, "")))
    .map((path) => path.slice(path.lastIndexOf("..") + 1))
    .some(
      (path) =>
        path.length >= least &&
        /^[^$~]*[\w.]/.test(path[0] ?? "") &&
        tailReaches(path, want, CLOSED),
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

/** Whether a word of the text of a substitution, joined to what follows the
 *  substitution, is such a path, as in `$(echo ~/)AGENTS.md`. The end of a
 *  substitution inside it may cut the path as well. */
function joinedReaches(
  body: string,
  after: string,
  want: readonly string[],
): boolean {
  if (after === "") return false;
  if (body.length * after.length > MAX_JOINED) return true;
  const words = new Set([
    ...body.split(/[\s;|&<>=()`]+/),
    ...body.replace(/[)`]/g, "").split(/[\s;|&<>=(]+/),
  ]);
  words.delete("");
  return [...words].some((word) =>
    readings(`${word}${after}`).some((path) => restReaches(path, want)),
  );
}

/** Whether a relative word whose first segment is a variable, substitution,
 *  brace group or `~name` can name `directory` or something below it. A
 *  substitution at the start stands for one part of the path, whatever is
 *  written in it. A path written out in it, or that goes on after its end, is
 *  checked too. */
export function leadReaches(word: string, directory: string): boolean {
  const folded = fold(word);
  const want = fold(directory).split("/");
  if (!/^[$`{~]/.test(folded) || !restReaches(folded.split("/"), want))
    return false;
  const group = leadingGroup(folded);
  if (group === 0) return true;
  const body = folded.slice(0, group);
  const after = folded.slice(group);
  return (
    bodyReaches(body, want) ||
    readings(`$x${after}`).some((path) => restReaches(path, want)) ||
    joinedReaches(body, after, want)
  );
}
