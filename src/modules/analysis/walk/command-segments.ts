// Token-value segments for evidence consumers, and the same segments with the lexer facts the
// working-directory tracker needs.

import { COMPOUND_STARTS } from "../shell/command-header.ts";
import {
  type StdinRedirection,
  separateRedirections,
  stdinRedirections,
} from "../shell/shell-input-redirection.ts";
import { SHELL_KEYWORDS } from "../shell/shell-lexer-tables.ts";
import { normalizeShellRedirections } from "../shell/shell-redirections.ts";
import { lexSegments } from "../shell/shell-scanner.ts";
import type { ShellSegment, ShellToken } from "../shell/shell-token.ts";
import { ASSIGNMENT } from "../shell/shell-wrapper-options.ts";
import { hasQuotedTilde, splitsExpansion } from "./segment-quoting.ts";

/** Segments flattened to plain token values plus the separators around each
 *  segment. This is the shared surface evidence consumers (SSH, Git, local
 *  scripts) build on, so the brake's lexer stays the one tokenizer. */
export interface CommandSegment {
  tokens: string[];
  preceding?: string;
  endedBy?: string;
}

/** A segment as the working-directory tracker reads it. Build it with `directorySegment`: the
 *  flags are facts only the lexer tokens hold, and the tracker's answers are sound only when
 *  they are true to them. */
export interface DirectorySegment extends CommandSegment {
  /** What the segment's own redirections may put on its stdin, in order. Unset when nothing. */
  stdinFrom?: readonly StdinRedirection[];
  /** The words of the command, where `tokens` also has the target of a redirection: of the
   *  second one in `> log< file`. */
  words?: string[];
  /** The segment has a here-document or here-string, so its body lines may follow as segments
   *  (the lexing is not sanitised). A producer that lexed text with the bodies already taken
   *  out may set it false. */
  heredoc: boolean;
  /** The segment has a redirection of any kind, which can fail. */
  redirected: boolean;
  /** A reserved word in command position is quoted, escaped, or follows a redirection, an
   *  assignment or a `command`/`builtin` prefix: the shell reads it as an ordinary word, not
   *  as the keyword its value spells. */
  disguisedKeyword: boolean;
  /** A `${` or backquote is not closed within the segment, or is closed in other quoting: the
   *  lexer split an expansion, and segments after it may be text inside it. */
  splitExpansion: boolean;
  /** A word starts with a `~` the shell does not expand because it or the rest of its tilde
   *  prefix is quoted or escaped (`"~"`, `\~`): a `cd` to it names a directory called `~`. */
  quotedTilde: boolean;
}

const HEREDOC_OPERATOR = /^\d*<<[-<]?$/;
/** Words that are reserved in command position. */
const RESERVED_WORDS: ReadonlySet<string> = new Set([
  ...SHELL_KEYWORDS,
  ...COMPOUND_STARTS,
  "fi",
  "done",
  "esac",
  "function",
  "time",
  "]]",
]);
/** Reserved words after which the next word is still in command position. */
const HEADER_WORDS: ReadonlySet<string> = new Set([...SHELL_KEYWORDS, "time"]);

export function commandSegments(command: string): CommandSegment[] {
  return directorySegments(command).map(({ tokens, preceding, endedBy }) => ({
    tokens,
    ...(preceding === undefined ? {} : { preceding }),
    ...(endedBy === undefined ? {} : { endedBy }),
  }));
}

export function directorySegments(command: string): DirectorySegment[] {
  return lexSegments(command, {
    tokensRemaining: Number.POSITIVE_INFINITY,
    substitutions: "skip",
  }).map(directorySegment);
}

/** One lexed segment as the tracker reads it: token values after `normalizeShellRedirections`,
 *  the separators around it, and the flags read from the tokens. */
export function directorySegment(segment: ShellSegment): DirectorySegment {
  const normalized = normalizeShellRedirections(segment.tokens);
  const { redirections } = normalized;
  const separated = normalizeShellRedirections(
    separateRedirections(segment.tokens),
  );
  const stdinFrom = stdinRedirections(segment, separated.redirections);
  return {
    tokens: normalized.tokens.map((token) => token.value),
    ...(segment.precededBy === undefined
      ? {}
      : { preceding: segment.precededBy }),
    ...(segment.endedBy === undefined ? {} : { endedBy: segment.endedBy }),
    ...(stdinFrom.length === 0 ? {} : { stdinFrom }),
    ...(separated.tokens.length === normalized.tokens.length
      ? {}
      : { words: separated.tokens.map((token) => token.value) }),
    heredoc: redirections.some((redirection) =>
      HEREDOC_OPERATOR.test(redirection.operator),
    ),
    redirected: redirections.length > 0,
    disguisedKeyword: disguisesKeyword(segment.tokens, normalized.tokens),
    splitExpansion: splitsExpansion(segment.tokens),
    quotedTilde: hasQuotedTilde(normalized.tokens),
  };
}

interface CommandPosition {
  /** An assignment, `command` or `builtin`, or a redirection came first: a reserved word now
   *  is an ordinary command word. */
  plain: boolean;
  /** The last word was `time`, `command` or `builtin`, whose options may follow. */
  options: boolean;
}

// A reserved word in command position that the shell does not read as one: quoted or escaped,
// or after a redirection, an assignment or a `command`/`builtin` prefix. `words` holds the
// tokens of `tokens` that are not redirections, as the same objects. A reserved word that is an
// argument is data and does not count.
function disguisesKeyword(
  tokens: readonly ShellToken[],
  words: readonly ShellToken[],
): boolean {
  const kept = new Set(words);
  const position: CommandPosition = { plain: false, options: false };
  for (const token of tokens) {
    if (!kept.has(token)) {
      position.plain = true;
      continue;
    }
    const step = commandStep(token, position);
    if (step === "disguised") return true;
    if (step === "argument") return false;
  }
  return false;
}

function commandStep(
  token: ShellToken,
  position: CommandPosition,
): "disguised" | "header" | "argument" {
  const { value } = token;
  if (RESERVED_WORDS.has(value)) {
    if (position.plain || token.raw !== value) return "disguised";
    position.options = value === "time";
    return HEADER_WORDS.has(value) ? "header" : "argument";
  }
  if (position.options && value.startsWith("-")) return "header";
  if (ASSIGNMENT.test(value) || value === "command" || value === "builtin") {
    position.plain = true;
    position.options = value === "command" || value === "builtin";
    return "header";
  }
  return "argument";
}
