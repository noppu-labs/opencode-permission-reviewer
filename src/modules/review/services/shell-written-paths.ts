// Finds a protected path that the text of a substitution writes out, in one piece or going on after its end.

import {
  advance,
  CLOSED,
  fold,
  matchesFrom,
} from "./shell-pattern-segments.ts";

type Path = readonly string[];

const LEADING_STEPS = /^(?:\.\.?\/+)+/;
const SPLIT = /[\s;|&<>=()`]+/;
/** Text right before a substitution. Of backticks, only where one opens a
 *  group that holds a `$(`. */
const GLUED_START = /[\w.?*\]](?:\$\(|`[^`]*\$\()/;
const FUNCTION = /\(\s*\)\s*[{(]/;
const MOVE = /(?:^|\{)(?:cd|chdir|pushd)$/;

function tailReaches(
  rest: Path,
  want: Path,
  state: typeof CLOSED,
  least = 1,
): boolean {
  for (let k = 1; k <= want.length - least; k++) {
    if (matchesFrom(rest, want.slice(k), state)) return true;
  }
  return false;
}

/** Whether the segments after the first, which stands for any leading part of
 *  `want` short of the whole of it, can be the rest of `want`. After a `..`
 *  step the lead can stand anywhere, so the part after the last `..` is tried
 *  the same way. */
export function restReaches([first = "", ...rest]: Path, want: Path): boolean {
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

/** Whether `path` is the end of `want` when its first part is only the end of a
 *  name. The rest of the name may stand before the substitution, as in
 *  `.c$(echo $(echo ?nfig/opencode/x))`. The first `least` parts have to fit. */
function cutStartReaches(
  [first = "", ...rest]: Path,
  want: Path,
  least: number,
): boolean {
  if (rest.length === 0 || /[{}$`()|]/.test(first)) return false;
  return tailReaches([`*${first}`, ...rest], want, CLOSED, least);
}

const isNamed = (part: string): boolean => part !== "" && part !== ".";

/** `parts` without each name that a `..` step takes back, and without the step.
 *  The first `kept` parts stay. */
function withoutSteps(parts: Path, kept: number): Path {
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
function readings(path: string, kept: number): readonly Path[] {
  const parts = path.split("/");
  const named = parts.filter((part, index) => index < kept || isNamed(part));
  const found: Path[] = [parts];
  if (named.length < parts.length) found.push(named);
  if (named.includes("..")) found.push(withoutSteps(named, kept));
  return found;
}

/** The words of a text as they stand, and those that go on after the end of a
 *  substitution in it. */
function wordsOf(text: string): { plain: Set<string>; glued: Set<string> } {
  const plain = new Set(text.split(SPLIT));
  // Each piece, then the sign that ends it.
  const pieces = text.split(/([)`])/);
  // Blanks before a `)` do not end a word that goes on after it. A backtick may
  // also open a group, and then they do.
  const joins = ["", ")", ")`"].map((closing) =>
    pieces
      .map((piece, index) => {
        if (index % 2 === 1) return "";
        const sign = pieces[index + 1];
        const ends = sign === undefined || closing.includes(sign);
        return ends ? piece.trimEnd() : piece;
      })
      .join(""),
  );
  const glued = new Set(joins.flatMap((joined) => joined.split(SPLIT)));
  plain.delete("");
  glued.delete("");
  return { plain, glued };
}

/** The relative paths among `words`, as in `$(cd ~; echo .c?nfig/opencode/x)`,
 *  each also from its last `..` step on. A name without a `/` counts only when
 *  the command changes directory. Words that start at the root, the home
 *  directory or a variable are checked elsewhere. */
function relativePaths(words: Iterable<string>, moves: boolean): Path[] {
  const least = moves ? 1 : 2;
  return [...words]
    .flatMap((word) =>
      readings(word.replace(LEADING_STEPS, ""), word.startsWith("/") ? 1 : 0),
    )
    .flatMap((path) => [path, path.slice(path.lastIndexOf("..") + 1)])
    .filter(
      (path) => path.length >= least && /^[^$~]*[\w.]/.test(path[0] ?? ""),
    );
}

/** The paths that a text shows, and whether the command changes directory. */
export class WrittenPaths {
  readonly #relative: readonly Path[];
  /** Paths whose first part stands for anything. */
  readonly #leading: readonly Path[];
  readonly #moves: boolean;
  /** Parts that a path with a cut start needs. One short name fits too much,
   *  so it counts only when the command has text before a substitution. */
  readonly #least: number;

  /** `after` is what follows the end of the substitution that holds `text`, as
   *  in `$(echo ~/)AGENTS.md`. */
  constructor(
    text: string,
    after: string,
    { moves, gluesStart }: { moves: boolean; gluesStart: boolean },
  ) {
    this.#least = gluesStart ? 1 : 2;
    const { plain, glued } = wordsOf(text);
    const words = [...new Set([...plain, ...glued])];
    const joined = after === "" ? [] : words.map((word) => `${word}${after}`);
    const leading = [...joined, ...[...glued].filter((one) => !plain.has(one))];
    this.#moves = moves;
    this.#relative = relativePaths([...words, ...joined], moves);
    this.#leading = leading.flatMap((word) => readings(word, 1));
  }

  reach(want: Path): boolean {
    return (
      this.#relative.some(
        (path) =>
          tailReaches(path, want, CLOSED) ||
          (this.#moves && cutStartReaches(path, want, this.#least)),
      ) || this.#leading.some((path) => restReaches(path, want))
    );
  }
}

/** Whether `$x` followed by `after` can be `want`. */
export const afterReaches = (after: string, want: Path): boolean =>
  readings(`$x${after}`, 1).some((path) => restReaches(path, want));

/** What a word's command shows besides the word, worked out when needed. */
export class CommandText {
  readonly moves: boolean;
  /** A substitution goes on a word that starts before it. */
  readonly gluesStart: boolean;
  /** Its parentheses do not pair up, as with one in quotes or in a `case`, or
   *  it defines a function. A substitution in it may then end later. */
  readonly isUnclear: boolean;
  readonly #text: string;
  readonly #answers = new Map<string, boolean>();
  #paths: WrittenPaths | undefined;

  constructor(text: string) {
    this.#text = fold(text.replace(/['"\\]/g, ""));
    this.moves = this.#text.split(SPLIT).some((word) => MOVE.test(word));
    this.gluesStart = GLUED_START.test(this.#text);
    this.isUnclear =
      FUNCTION.test(this.#text) ||
      this.#text.split("(").length !== this.#text.split(")").length;
  }

  /** Whether any part of the command writes `want` out. */
  reach(want: Path): boolean {
    const key = want.join("/");
    const known = this.#answers.get(key);
    if (known !== undefined) return known;
    this.#paths ??= new WrittenPaths(this.#text, "", this);
    const answer = this.#paths.reach(want);
    this.#answers.set(key, answer);
    return answer;
  }
}
