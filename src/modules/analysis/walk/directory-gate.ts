// The lexical gate of the working-directory tracker: whether anything in a command could move the
// shell at all. When nothing can, every command runs in the start directory and no walk is needed.

import { isExpandedWord, segmentHead } from "./command-heads.ts";
import type { DirectorySegment } from "./command-segments.ts";
import { WALK_MOVERS } from "./directory-forms.ts";

/** The walk's movers and `exec`, matched anywhere in any token, quoted or not, so a word the
 *  lexer misplaced is still seen. Without one, nothing moves the shell, and what changes how
 *  `cd` resolves does not matter. `.` is matched as a whole token. */
const MOVING_WORD = new RegExp(
  `(?:^|\\W)(?:${[...WALK_MOVERS, "exec"].filter((word) => word !== ".").join("|")})(?!\\w)`,
);
/** In a token glued across lines, text that may be a `.` or an expanded command word. */
const GLUED_HEAD = /(?:^|[\s;&|(])\.(?:\s|$)|[$`*?[{]/;

type Neighbours = DirectorySegment;

/** Whether anything in the command could move the shell. When it cannot, every command runs
 *  where the first one does. */
export function mayMoveShell(segments: ReadonlyArray<Neighbours>): boolean {
  return (
    gluedHeredoc(segments) ||
    segments.some(
      (segment) =>
        segment.tokens.some(
          (token) => token === "." || MOVING_WORD.test(token),
        ) || expandedHead(segment),
    )
  );
}

// A quote in a here-document body can glue the commands after it into one token, where a `.`
// or a `$cmd` head is no longer a word of its own.
function gluedHeredoc(segments: ReadonlyArray<Neighbours>): boolean {
  return (
    segments.some((segment) => segment.heredoc) &&
    segments.some((segment) =>
      segment.tokens.some(
        (token) => token.includes("\n") && GLUED_HEAD.test(token),
      ),
    )
  );
}

// A command word that comes from an expansion. After a `)` the words may continue a command
// whose word has not appeared yet, with a glued tail first, so the first two count there.
function expandedHead(segment: Neighbours): boolean {
  const head = segmentHead(segment.tokens);
  if (head.word === undefined) return false;
  const words =
    segment.preceding === ")"
      ? [head.word, ...head.args.slice(0, 1)]
      : [head.word];
  return words.some(isExpandedWord);
}
