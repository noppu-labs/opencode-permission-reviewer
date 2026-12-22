// The words and redirections of each ssh a command runs, also where the lexer ended its segment at the parenthesis of a substitution.

import { COMPOUND_STARTS } from "../../analysis/shell/command-header.ts";
import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";
import { findSshIndex } from "./ssh-command-segments.ts";

export interface SshCall {
  /** The words of the whole command. In `ssh $(cat host) bash` a `$` stands
   *  for the substitution. */
  tokens: readonly string[];
  sshIndex: number;
  stdinFrom: NonNullable<ShellCommandSegmentWithDirectory["stdinFrom"]>;
}

/** The calls by the index of the segment that holds their `ssh`. A command
 *  has one call at most: a later `ssh` among its words is an operand. Each
 *  segment is read once. */
export function sshCalls(
  segments: readonly ShellCommandSegmentWithDirectory[],
): ReadonlyMap<number, SshCall> {
  const next = continuations(segments);
  const continued = new Set(next.values());
  const calls = new Map<number, SshCall>();
  for (const start of segments.keys()) {
    if (continued.has(start)) continue;
    const parts = [start];
    for (let at = next.get(start); at !== undefined; at = next.get(at))
      parts.push(at);
    const owner = parts.find(
      (at) => findSshIndex(segments[at]?.tokens ?? []) >= 0,
    );
    if (owner !== undefined)
      calls.set(owner, joinedCall(parts.flatMap((at) => segments[at] ?? [])));
  }
  return calls;
}

function joinedCall(
  parts: readonly ShellCommandSegmentWithDirectory[],
): SshCall {
  const tokens: string[] = [];
  for (const part of parts) appendWords(tokens, part.tokens);
  return {
    tokens,
    sshIndex: findSshIndex(tokens),
    stdinFrom: parts.flatMap(({ stdinFrom }) => stdinFrom ?? []),
  };
}

/** `$(user)@h` is one word. */
function appendWords(tokens: string[], words: readonly string[]): void {
  for (const [index, word] of words.entries()) {
    if (index === 0 && word.startsWith("@") && tokens.length > 0)
      tokens.push(`${tokens.pop()}${word}`);
    else tokens.push(word);
  }
}

/** For each segment that ends in a substitution, the segment after it that
 *  goes on with the same command. In `f() { ssh h; }` and `case x in (a) ssh h`
 *  a new command starts there. */
function continuations(
  segments: readonly ShellCommandSegmentWithDirectory[],
): Map<number, number> {
  const next = new Map<number, number>();
  const open: number[] = [];
  for (const [index, { endedBy }] of segments.entries()) {
    if (endedBy === "(") open.push(index);
    if (endedBy !== ")") continue;
    const start = open.pop();
    const after = segments[index + 1];
    if (
      start !== undefined &&
      after?.preceding === ")" &&
      !COMPOUND_STARTS.has(after.tokens[0] ?? "") &&
      segments[start]?.tokens[0] !== "case"
    )
      next.set(start, index + 1);
  }
  return next;
}
