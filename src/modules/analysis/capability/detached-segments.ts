// Which walked segments run commands away from the directory the segment itself runs in.

import { SHELL_BINARIES } from "../shell/shell-lexer-tables.ts";
import { normalizeShellRedirections } from "../shell/shell-redirections.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import {
  isDirectoryWrapper,
  prefixChangesDirectory,
} from "../walk/command-directories.ts";
import { mayMoveShell } from "../walk/directory-gate.ts";
import type { PeeledHead } from "../walk/walk-sink.ts";
import type { Walked } from "./command-walk.ts";

const WRAPPER = "a wrapper runs the command in another directory, root or host";
const STARTUP_FILE =
  "a shell reads a startup file that may change the working directory";
const LOGIN_OR_INTERACTIVE = /^-[A-Za-z]*[il]/;
const STRING_MOVES = "a command string may change the working directory";
const STRING_TRUNCATED =
  "the analysis stopped short in a command string, which may change the working directory";

export interface DetachedSegments {
  effectiveSegments: number[];
  segmentDetached: (string | undefined)[];
  segmentOwnRedirections: number[];
}

/** For each walked part, why its commands may run away from the part's
 *  directory: a wrapper before one of them at any level moves it
 *  (`prefixChangesDirectory`, an ssh remote command), a shell reads a
 *  startup file first (`BASH_ENV`, a login or interactive shell), or a
 *  command string the walk re-lexed may move its shell (the tracker's
 *  lexical gate over its segments). Each `segmentRedirections` entry starts with the redirections
 *  of the part's own segment, which the walk normalizes first. */
export function detachedSegments(walked: Walked): DetachedSegments {
  const bashEnv = walked.segments.some(namesBashEnv);
  return {
    effectiveSegments: [...walked.owners],
    segmentDetached: walked.segmentHeads.map(
      (heads) =>
        startupReason(heads, bashEnv) ??
        detachedReason(heads, walked.truncated),
    ),
    segmentOwnRedirections: walked.parts.map(
      (part) =>
        normalizeShellRedirections(part.segment.tokens).redirections.length,
    ),
  };
}

function detachedReason(
  heads: readonly PeeledHead[],
  truncated: boolean,
): string | undefined {
  const levels = lastHeads(heads);
  if (levels === undefined) return WRAPPER;
  for (const [words, last] of levels) {
    // A last command that is itself a wrapper of the table hands what it runs to a later
    // level (`env -C /x -S '…'`), so its words are read to the end.
    const end = isDirectoryWrapper(last.head) ? words.length : last.index + 1;
    if (prefixChangesDirectory(words.slice(0, end).map(tokenValue)))
      return WRAPPER;
  }
  const strings = relexedLevels([...levels.keys()]);
  if (strings.length === 0) return undefined;
  if (truncated) return STRING_TRUNCATED;
  // A level's words lost their redirections, so a here-document is assumed and a word glued
  // across lines is read as the gate reads one.
  const segments = strings.map((words) => ({
    tokens: words.map(tokenValue),
    heredoc: true,
    redirected: false,
    disguisedKeyword: false,
    splitExpansion: false,
    quotedTilde: false,
  }));
  return mayMoveShell(segments) ? STRING_MOVES : undefined;
}

/** Each level's words, in walk order, with its last command, or undefined
 *  when a command runs on a remote host. A prefix that changes directory
 *  still does with more words after it, so the one before the last command
 *  stands for the rest; it ends with that command, as a wrapper counts as a
 *  word before what it runs. */
function lastHeads(
  heads: readonly PeeledHead[],
): Map<readonly ShellToken[], PeeledHead> | undefined {
  const levels = new Map<readonly ShellToken[], PeeledHead>();
  for (const head of heads) {
    if (head.remote) return undefined;
    const last = levels.get(head.tokens);
    if (last === undefined || head.index > last.index)
      levels.set(head.tokens, head);
  }
  return levels;
}

/** A `BASH_ENV` anywhere in the command (an assignment before a bash, an env
 *  argument, an export, a command string's) may name a file a bash runs
 *  first; a login or interactive shell reads its profile or rc file. Either
 *  may change directory before the shell's own commands run. */
function startupReason(
  heads: readonly PeeledHead[],
  bashEnv: boolean,
): string | undefined {
  const reads = heads.some(
    (head) =>
      (bashEnv && head.head === "bash") ||
      (SHELL_BINARIES.has(head.head) && startsAsLogin(head)),
  );
  return reads ? STARTUP_FILE : undefined;
}

/** Any option word after the shell that asks for a login or interactive
 *  shell (`-l`, `-i`, `-lc`, `--login`), wherever it sits: a word past the
 *  options read as one is the stricter reading. */
function startsAsLogin(head: PeeledHead): boolean {
  return head.tokens
    .slice(head.index + 1)
    .some(
      ({ value }) =>
        value === "--login" ||
        (!value.startsWith("--") && LOGIN_OR_INTERACTIVE.test(value)),
    );
}

function namesBashEnv(segment: { tokens: readonly ShellToken[] }): boolean {
  return segment.tokens.some(
    (token) =>
      token.raw.includes("BASH_ENV") || token.value.includes("BASH_ENV"),
  );
}

function tokenValue(token: ShellToken): string {
  return token.value;
}

/** The levels a command string's re-lexing made: each word list after the
 *  segment's own, except an operand tail, whose words an earlier level
 *  holds. */
function relexedLevels(
  levels: readonly (readonly ShellToken[])[],
): (readonly ShellToken[])[] {
  const seen = new Set<ShellToken>(levels[0] ?? []);
  const relexed: (readonly ShellToken[])[] = [];
  for (const words of levels.slice(1)) {
    if (!words.every((token) => seen.has(token))) relexed.push(words);
    for (const token of words) seen.add(token);
  }
  return relexed;
}
