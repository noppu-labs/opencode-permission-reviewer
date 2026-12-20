import { isAbsolute, relative, sep } from "node:path";
import { wildcardMatches } from "./wildcard-match.ts";

const PATTERN_CHARS = new Set([
  "*",
  "?",
  "[",
  "{",
  "}",
  "$",
  "`",
  "(",
  ")",
  "|",
]);
// A segment holding one of these matches on its literal prefix alone: brace
// groups, variables, substitutions, and zsh or extglob `(a|b)` groups.
const PREFIX_ONLY = new Set(["{", "}", "$", "`", "(", ")", "|"]);
// Extglob operators that open a group with the `(` after them.
const EXTGLOB_OPERATORS = new Set(["+", "@", "!"]);

const fold = (value: string): string => value.toLowerCase();

interface PathApi {
  relative(from: string, to: string): string;
  isAbsolute(path: string): boolean;
  sep: string;
}
const NATIVE_PATH: PathApi = { relative, isAbsolute, sep };

/** Case-folded containment of `path` in `directory`, the directory itself
 *  included. `paths` is the platform's path module unless a test passes
 *  another. */
export function within(
  path: string,
  directory: string,
  paths: PathApi = NATIVE_PATH,
): boolean {
  const rel = paths.relative(fold(directory), fold(path));
  if (rel === "") return true;
  if (paths.isAbsolute(rel) || rel === "..") return false;
  return !rel.startsWith(`..${paths.sep}`);
}

/** Brace groups, `$(` and backtick pairs still open. A group that holds a
 *  `/` is cut by the path split, so its later pieces arrive as segments of
 *  their own. */
interface GroupState {
  braces: number;
  parens: number;
  tick: boolean;
}

function isOpen(state: GroupState): boolean {
  return state.braces > 0 || state.parens > 0 || state.tick;
}

/** The state after reading `segment`, given the state before it. */
function advance(state: GroupState, segment: string): GroupState {
  let { braces, parens, tick } = state;
  for (let i = 0; i < segment.length; i++) {
    const char = segment[i];
    if (char === "$" && segment[i + 1] === "(") {
      parens++;
      i++;
    } else if (char === "{") braces++;
    else if (char === "}") braces = Math.max(0, braces - 1);
    else if (char === ")") parens = Math.max(0, parens - 1);
    else if (char === "`") tick = !tick;
  }
  return { braces, parens, tick };
}

function literalPrefix(segment: string): string {
  for (let i = 0; i < segment.length; i++) {
    const char = segment[i] ?? "";
    if (!PATTERN_CHARS.has(char)) continue;
    const operator =
      char === "(" && EXTGLOB_OPERATORS.has(segment[i - 1] ?? "");
    return segment.slice(0, operator ? i - 1 : i);
  }
  return segment;
}

function segmentReaches(segment: string, target: string): boolean {
  if (segment === target) return true;
  const chars = [...segment];
  if (!chars.some((c) => PATTERN_CHARS.has(c))) return false;
  if (!target.startsWith(literalPrefix(segment))) return false;
  if (chars.some((c) => PREFIX_ONLY.has(c))) return true;
  return wildcardMatches(segment, target);
}

const CLOSED: GroupState = { braces: 0, parens: 0, tick: false };

function matchesFrom(
  have: readonly string[],
  want: readonly string[],
  start: GroupState,
): boolean {
  if (have.length < want.length) return false;
  let state = start;
  for (let i = 0; i < want.length; i++) {
    const segment = have[i] as string;
    if (!isOpen(state) && !segmentReaches(segment, want[i] as string)) {
      return false;
    }
    state = advance(state, segment);
  }
  return true;
}

/** See `patternReaches`. */
export function segmentsReach(path: string, directory: string): boolean {
  return matchesFrom(fold(path).split("/"), fold(directory).split("/"), CLOSED);
}

function tailReaches(
  rest: readonly string[],
  want: readonly string[],
  state: GroupState,
): boolean {
  for (let k = 1; k < want.length; k++) {
    if (matchesFrom(rest, want.slice(k), state)) return true;
  }
  return false;
}

/** Whether a relative word whose first segment is a variable, substitution,
 *  brace group or `~name` can name `directory` or something below it, the
 *  first segment standing for any leading part of `directory` short of the
 *  whole of it. After a `..` step the lead can stand anywhere, so the part
 *  after the last `..` is tried the same way. */
export function leadReaches(word: string, directory: string): boolean {
  const [first = "", ...rest] = fold(word).split("/");
  if (rest.length === 0 || !/^[$`{~]/.test(first)) return false;
  const want = fold(directory).split("/");
  if (tailReaches(rest, want, advance(CLOSED, first))) return true;
  const up = rest.lastIndexOf("..");
  if (up === -1) return false;
  const state = [first, ...rest.slice(0, up + 1)].reduce(
    (current, segment) => advance(current, segment),
    CLOSED,
  );
  return tailReaches(rest.slice(up + 1), want, state);
}
