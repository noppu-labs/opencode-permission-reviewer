// The effective-command walk: peels one level of a segment and re-enters command strings and operand tails under the depth and expansion caps.

import { elementAt } from "../../../utils/element-at.ts";
import { wrapperCommandString } from "../shell/shell-command-strings.ts";
import { shellBasename as basename } from "../shell/shell-lexer.ts";
import { TRANSPARENT_WRAPPERS } from "../shell/shell-lexer-tables.ts";
import {
  normalizeShellRedirections,
  type ShellRedirection,
} from "../shell/shell-redirections.ts";
import { shellReadsStdin } from "../shell/shell-script-readers.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import {
  commandStart,
  joinsWords,
  skipWrapperArguments,
  timeoutCommandIndex,
} from "../shell/shell-wrapper-options.ts";
import { remoteCommandTexts } from "../ssh/ssh-remote-command.ts";
import { peelEnv } from "./env-readings.ts";
import { operandTailIndex } from "./operand-tail-index.ts";
import {
  continuedSegments,
  segmentsAfterHeredoc,
} from "./substitution-tail-segments.ts";
import { walkLimitReached } from "./walk-limits.ts";
import { reanalysisSegments } from "./walk-reanalysis.ts";
import type {
  EnvOptionsReading,
  WalkLevel,
  WalkSink,
  WalkTail,
} from "./walk-sink.ts";
import { peelWatch } from "./watch-command.ts";

export function walk(
  tokens: ShellToken[],
  sink: WalkSink,
  inheritedRedirections: ShellRedirection[],
  depth: number,
  remote = false,
  reading: EnvOptionsReading = "both",
  tail: WalkTail = "none",
): void {
  // Depth and expansion budget: recursion here is driven by the (untrusted)
  // command text, so both bounds are hard stops, not tuning knobs. Hitting
  // either one marks the analysis truncated so downstream gates know the
  // collected commands do not cover the whole command.
  if (walkLimitReached(sink, depth)) {
    sink.truncated = true;
    return;
  }
  const normalized = normalizeShellRedirections(tokens);
  if (depth > 0) for (const own of normalized.redirections) own.depth = depth;
  sink.segmentRedirections.push(...normalized.redirections);
  const words = normalized.tokens;
  const level: WalkLevel = {
    sink,
    redirections: [...inheritedRedirections, ...normalized.redirections],
    depth,
    remote,
    reading,
    tail,
  };
  let i: number | undefined = commandStart(words);
  while (i !== undefined && i < words.length) i = peel(words, i, level);
}

/** Resolve the word at `i`. Returns the index to resume at after a
 *  transparent wrapper, or `undefined` once this level is done. */
function peel(
  words: ShellToken[],
  i: number,
  level: WalkLevel,
): number | undefined {
  const word = elementAt(words, i, "tokens").value;
  if (word === "--") return undefined;
  const base = basename(word);
  level.sink.heads?.push({
    head: base,
    tokens: words,
    index: i,
    remote: level.remote,
  });
  if (base === "env") return peelEnv(words, i, level, { reanalyze, walkTail });
  if (base === "timeout") {
    walkTail(words, timeoutCommandIndex(words, i), level);
    return undefined;
  }
  if (base === "watch")
    return peelWatch(words, i, (text) => reanalyze(text, level));
  if (base === "time")
    return commandStart(words, skipWrapperArguments(words, i, base));
  if (TRANSPARENT_WRAPPERS.has(base))
    return peelTransparent(words, i, base, level);
  peelCommand(words, i, base, level);
  return undefined;
}

/** The index of the command after the transparent wrapper at `i`. The first
 *  wrapper of a level that joins its words takes the empty ones out of
 *  `words`, the level's own list. */
function peelTransparent(
  words: ShellToken[],
  i: number,
  base: string,
  level: WalkLevel,
): number {
  const start = skipWrapperArguments(words, i, base);
  if (level.joined === true || !joinsWords(words, i, start, base)) return start;
  level.joined = true;
  const rest = words.splice(start);
  for (const word of rest) if (word.value !== "") words.push(word);
  return start;
}

/** The checks after the transparent wrappers, in order: a command string,
 *  an operand tail, or the effective command itself. */
function peelCommand(
  words: ShellToken[],
  i: number,
  base: string,
  level: WalkLevel,
): void {
  const commandString = wrapperCommandString(words, i, base);
  if (commandString !== null && shellReadsStdin(words, i))
    level.sink.stdinShells.push(level.redirections);
  if (reanalyzeIfPresent(commandString, level)) return;
  const remotes = remoteCommandTexts(
    words,
    i,
    base,
    level.sink.budget.previousSsh === true,
  );
  if (remotes !== undefined) {
    const remote = { ...level, remote: true };
    for (const text of remotes)
      if (!reanalyzeIfPresent(text, remote))
        level.sink.bareSsh.push(level.redirections);
    return;
  }
  const tail = operandTailIndex(words, i, base);
  if (tail !== undefined) {
    walkTail(words, tail, level);
    return;
  }
  const { sink } = level;
  sink.commands.push(words.slice(i));
  sink.tails.push(level.tail !== "none");
  sink.redirections.push(level.redirections);
  sink.budget.remainingCommands -= 1;
}

function reanalyzeIfPresent(text: string | null, level: WalkLevel): boolean {
  if (text === null) return false;
  reanalyze(text, level);
  return true;
}

/** Re-lex a command string and walk each of its segments one level deeper. */
function reanalyze(text: string, level: WalkLevel): void {
  const { segments, heredoc } = reanalysisSegments(text, level.sink);
  const tails = continuedSegments(segments);
  const unread = new Set(heredoc ? segmentsAfterHeredoc(segments) : []);
  segments.forEach((segment, index) => {
    let tail: WalkTail = tails.has(segment) ? "word" : "none";
    if (index === 0 && level.tail === "word") tail = "word";
    if (level.tail === "unread" || unread.has(segment)) tail = "unread";
    walkDeeper(segment.tokens, { ...level, tail });
  });
}

/** Walk the operand tail from `start` one level deeper, if any is left. */
function walkTail(words: ShellToken[], start: number, level: WalkLevel): void {
  if (start < words.length) walkDeeper(words.slice(start), level);
}

function walkDeeper(tokens: ShellToken[], level: WalkLevel): void {
  const { sink, redirections, depth, remote, reading, tail } = level;
  walk(tokens, sink, redirections, depth + 1, remote, reading, tail);
}
