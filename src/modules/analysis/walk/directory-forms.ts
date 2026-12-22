// The forms the working-directory walk recognises but does not model, and the words it treats as
// moving the shell or running code it cannot see. An unmodelled form or a code-running word makes
// every later command unknown; cd, pushd and popd move the directory set instead.

import {
  isExpandedWord,
  type SegmentHead,
  STATE_HEADS,
} from "./command-heads.ts";
import type { DirectorySegment } from "./command-segments.ts";

export const FUNCTION_OR_EVAL =
  "a function or eval may change the working directory";
export const UNMODELLED =
  "a shell form the tracker does not model may change the working directory";
type Neighbours = DirectorySegment;

/** Why the segment itself is a form the walk does not model, read before it is reported. */
export function unmodelledSegment(
  segment: Neighbours,
  head: SegmentHead,
  next: Neighbours | undefined,
): string | undefined {
  // A function definition: its body runs wherever and whenever it is called.
  if (
    head.header.some((word) => word.keyword === "function") ||
    definesFunction(segment, next)
  )
    return FUNCTION_OR_EVAL;
  // `[[ a && b ]]` and `(( … ))` lex as separate commands, and a quoted `]]` ends neither.
  if (head.word === "[[") return UNMODELLED;
  if (opensArithmetic(segment, head, next)) return UNMODELLED;
  return undefined;
}

/** `NAME ()`: a segment ended by `(` and an empty one ended by `)`. A `$()` or `x=()` ends in
 *  `$` or `=` instead. */
export function definesFunction(
  segment: Neighbours,
  next: Neighbours | undefined,
): boolean {
  const last = segment.tokens.at(-1);
  return (
    last !== undefined &&
    !last.endsWith("$") &&
    !last.endsWith("=") &&
    segment.endedBy === "(" &&
    next?.tokens.length === 0 &&
    next.endedBy === ")"
  );
}

/** How many compounds the segment's closing words end: each `}` header word, and a `fi`,
 *  `done` or `esac` command word. */
export function closesCompound(head: SegmentHead): number {
  const braces = head.header.filter((word) => word.keyword === "}").length;
  const word = head.word;
  return braces + (word === "fi" || word === "done" || word === "esac" ? 1 : 0);
}

// `((` starting a command, or `for ((` or `select ((`: two parentheses with nothing between them.
function opensArithmetic(
  segment: Neighbours,
  head: SegmentHead,
  next: Neighbours | undefined,
): boolean {
  const starts = !head.runs || head.word === "for" || head.word === "select";
  return (
    starts &&
    segment.endedBy === "(" &&
    next?.tokens.length === 0 &&
    next.endedBy === "("
  );
}

/** Builtins that run text as commands, or a file in this shell. */
const EVALUATING: ReadonlySet<string> = new Set(["eval", "source", "."]);
/** Words that may sit before the command word. */
const PREFIX_WORDS: ReadonlySet<string> = new Set([
  "builtin",
  "command",
  "time",
]);
/** Words the walk moves the shell at, or poisons at because they may run code: the lexical gate
 *  is built from them, so a command without any of them needs no walk. */
export const WALK_MOVERS: ReadonlySet<string> = new Set([
  "cd",
  "pushd",
  "popd",
  ...EVALUATING,
  "fc",
  "mapfile",
  "readarray",
  "trap",
  "alias",
  "enable",
]);

/** A command word that runs text or a file the walk cannot see, or comes from an expansion:
 *  `mapfile -C` and `readarray -C` run a callback, `fc` reruns history. */
export function evaluates(word: string, args: readonly string[] = []): boolean {
  if (word === "mapfile" || word === "readarray")
    return args.some((arg) => /^-\w*C/.test(arg));
  return EVALUATING.has(word) || word === "fc" || isExpandedWord(word);
}

/** A word that moves the shell, runs unseen code, or may hide such a word after it. */
function movesOrPrefixes(word: string, args: readonly string[] = []): boolean {
  return (
    word === "cd" ||
    word === "pushd" ||
    word === "popd" ||
    evaluates(word, args) ||
    PREFIX_WORDS.has(word)
  );
}

/** A word heading the words after a `)` that the walk cannot follow from there. */
export function continuedHeadMoves(
  word: string,
  args: readonly string[],
): boolean {
  return movesOrPrefixes(word, args) || STATE_HEADS.has(word);
}
