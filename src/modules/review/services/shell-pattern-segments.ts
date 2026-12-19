import { wildcardMatches } from "./wildcard-match.ts";

const PATTERN_CHARS = new Set(["*", "?", "[", "{", "}", "$", "`"]);

export const fold = (value: string): string => value.toLowerCase();

/** Whether a segment is inside a brace group, `$(...)` or backtick pair
 *  after reading `segment`, given the state before it. A group that holds a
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
    if (PATTERN_CHARS.has(segment[i] ?? "")) return segment.slice(0, i);
  }
  return segment;
}

function segmentReaches(segment: string, target: string): boolean {
  if (segment === target) return true;
  const chars = [...segment];
  if (!chars.some((c) => PATTERN_CHARS.has(c))) return false;
  if (!target.startsWith(literalPrefix(segment))) return false;
  if (chars.some((c) => c === "{" || c === "}" || c === "$" || c === "`")) {
    return true;
  }
  return wildcardMatches(segment, target);
}

const CLOSED: GroupState = { braces: 0, parens: 0, tick: false };

function matchFrom(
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
  return matchFrom(fold(path).split("/"), fold(directory).split("/"), CLOSED);
}

/** Whether a relative word whose first segment is a variable, substitution,
 *  brace group or `~name` can name `directory` or something below it, the
 *  first segment standing for any leading part of `directory` short of the
 *  whole of it. */
export function leadReaches(word: string, directory: string): boolean {
  const [first = "", ...rest] = fold(word).split("/");
  if (rest.length === 0 || !/^[$`{~]/.test(first)) return false;
  const want = fold(directory).split("/");
  const state = advance(CLOSED, first);
  for (let k = 1; k < want.length; k++) {
    if (matchFrom(rest, want.slice(k), state)) return true;
  }
  return false;
}
