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

const LEADING_STEPS = /^(?:\.\.?\/)+/;

/** Whether a relative path written out in the text of a substitution is the
 *  end of `want`, as in `$(cd ~; echo .c?nfig/opencode/x)`. A name without a
 *  `/` counts only when the text changes directory. Words that start at the
 *  root, the home directory or a variable are checked elsewhere. */
function bodyReaches(body: string, want: readonly string[]): boolean {
  const words = body.split(/[\s;|&<>=()`]+/);
  const least = words.some((word) => /^(?:cd|pushd)$/.test(word)) ? 1 : 2;
  return words
    .map((word) => word.replace(LEADING_STEPS, "").split("/"))
    .some(
      (path) =>
        path.length >= least &&
        /^[^$~]*[\w.]/.test(path[0] ?? "") &&
        tailReaches(path, want, CLOSED),
    );
}

/** Whether the segments of `word` after its first, which stands for any
 *  leading part of `want` short of the whole of it, can be the rest of
 *  `want`. After a `..` step the lead can stand anywhere, so the part after
 *  the last `..` is tried the same way. */
function restReaches(word: string, want: readonly string[]): boolean {
  const [first = "", ...rest] = word.split("/");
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
 *  brace group or `~name` can name `directory` or something below it. A
 *  substitution at the start stands for one part of the path, whatever is
 *  written in it; a path written out in it is checked on its own. */
export function leadReaches(word: string, directory: string): boolean {
  const folded = fold(word);
  const want = fold(directory).split("/");
  if (!/^[$`{~]/.test(folded) || !restReaches(folded, want)) return false;
  const group = leadingGroup(folded);
  return (
    group === 0 ||
    bodyReaches(folded.slice(0, group), want) ||
    restReaches(`$x${folded.slice(group)}`, want)
  );
}
