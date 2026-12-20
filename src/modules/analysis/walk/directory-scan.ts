// Where the text of a command stops the walk's answers from being trusted, found without the
// walk: every segment from that point on is unknown, whatever frame the walk thought it was in.

import type { DirectorySegment } from "./command-segments.ts";

type ScannedSegment = DirectorySegment;

export interface UnknownFrom {
  readonly index: number;
  readonly reason: string;
}

const HEREDOC = "a here-document may hide the working directory";
const DISGUISED =
  "a quoted or redirected keyword may not open or close what it spells";
const SEARCH_PATH =
  "the command changes a variable cd reads, such as CDPATH or HOME";
const SPLIT_EXPANSION =
  "an expansion split across commands may hide what runs in it";

/** A mention of a variable that redirects `cd`: CDPATH or OLDPWD anywhere, HOME or PWD as a bare
 *  word or an assigning expansion (`${HOME:=…}`) but not a `$HOME` reading, and any indirect
 *  expansion (`${!name…}`), whose target is computed. */
const SEARCH_VARIABLE =
  /CDPATH|OLDPWD|(?:^|[^$\w{])(?:HOME|PWD)\b|^-[A-Za-z]*(?:HOME|PWD)\b|\$\{(?:HOME|PWD):?[-=?+]|\$\{!/;

/** Builtins that assign to variables they are given by name. */
const ASSIGNING: ReadonlySet<string> = new Set([
  "declare",
  "typeset",
  "local",
  "export",
  "readonly",
  "read",
  "printf",
  "mapfile",
  "readarray",
  "unset",
  "getopts",
  "let",
]);
/** A word whose name part, before any `=`, comes from an expansion. */
const COMPUTED_NAME = /^[^=]*[$`{}*?[]/;
/** An arithmetic assignment: `=` that is not a comparison, or `++`/`--`. */
const ARITHMETIC_ASSIGNMENT = /(?:^|[^=!<>])=(?!=)|\+\+|--/;

/** The first segment no answer can be trusted from, if any. */
export function unknownFrom(
  segments: ReadonlyArray<ScannedSegment>,
): UnknownFrom | undefined {
  const found = [
    hiddenByHeredoc(segments),
    segments.findIndex((segment) =>
      segment.tokens.some((token) => SEARCH_VARIABLE.test(token)),
    ),
    computedAssignment(segments),
    segments.findIndex((segment) => segment.disguisedKeyword),
    segments.findIndex((segment) => segment.tokens.some(opensSplitExpansion)),
  ];
  const reasons = [
    HEREDOC,
    SEARCH_PATH,
    SEARCH_PATH,
    DISGUISED,
    SPLIT_EXPANSION,
  ];
  let best: UnknownFrom | undefined;
  for (const [position, index] of found.entries())
    if (index >= 0 && (best === undefined || index < best.index))
      best = { index, reason: reasons[position] ?? SEARCH_PATH };
  return best;
}

// A here-document body is lexed as commands, keywords included, and a quote in it can glue the
// commands after it into one token: everything after the first here-document, and any token
// holding a line break once one is present, is not tracked.
function hiddenByHeredoc(segments: ReadonlyArray<ScannedSegment>): number {
  const heredoc = segments.findIndex((segment) => segment.heredoc);
  if (heredoc < 0) return -1;
  const glued = segments.findIndex((segment) =>
    segment.tokens.some((token) => token.includes("\n")),
  );
  return glued < 0 ? heredoc + 1 : Math.min(heredoc + 1, glued);
}

// The lexer does not read `${…}` or backquotes as one word, so an operator inside one splits it
// into segments and its text is walked as commands: a token with an unclosed `${` or an odd
// number of backquotes starts such a split.
function opensSplitExpansion(token: string): boolean {
  let depth = 0;
  for (let index = 0; index < token.length; index += 1)
    if (token.startsWith("${", index)) depth += 1;
    else if (token[index] === "}" && depth > 0) depth -= 1;
  return depth > 0 || (token.split("`").length - 1) % 2 === 1;
}

// A variable assigned under a computed name may be CDPATH or HOME. A command split by `(` and
// `)` is read as one, so `export X=$(…) $name=/` counts.
function computedAssignment(segments: ReadonlyArray<ScannedSegment>): number {
  let assigning = false;
  let arithmetic = 0;
  for (const [index, segment] of segments.entries()) {
    const { tokens, preceding } = segment;
    const continues = preceding === "(" || preceding === ")";
    assigning = (continues && assigning) || assigns(tokens);
    if (assigning && tokens.some(namesComputed)) return index;
    arithmetic = arithmeticDepth(arithmetic, segment, segments[index + 1]);
    if (arithmetic > 0 && computedArithmetic(tokens)) return index;
  }
  return -1;
}

// `printf` assigns only with `-v`, also glued to the name (`-vNAME`).
function assigns(tokens: readonly string[]): boolean {
  return tokens.some(
    (token) =>
      (ASSIGNING.has(token) && token !== "printf") ||
      (token === "printf" && tokens.some((arg) => arg.startsWith("-v"))),
  );
}

// A name from an expansion, or `-n`, which makes a name refer to another variable.
function namesComputed(token: string): boolean {
  return COMPUTED_NAME.test(token) || /^-\w*n/.test(token);
}

// `$((` and `((` open arithmetic; nested parentheses inside it stay arithmetic.
function arithmeticDepth(
  depth: number,
  segment: ScannedSegment,
  next: ScannedSegment | undefined,
): number {
  if (depth > 0) {
    if (segment.endedBy === "(") return depth + 1;
    if (segment.endedBy === ")") return depth - 1;
    return depth;
  }
  const opens =
    segment.endedBy === "(" &&
    next?.tokens.length === 0 &&
    next.endedBy === "(";
  return opens ? 1 : 0;
}

function computedArithmetic(tokens: readonly string[]): boolean {
  return (
    tokens.some((token) => /[$`]/.test(token)) &&
    tokens.some((token) => ARITHMETIC_ASSIGNMENT.test(token))
  );
}
