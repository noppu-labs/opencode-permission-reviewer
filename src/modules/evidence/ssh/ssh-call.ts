// The words and redirections of each ssh a command runs, also where the lexer ended its segment at the parenthesis of a substitution.

import { commandParts } from "../../analysis/ssh/split-commands.ts";
import type { CommandLine } from "../../analysis/ssh/ssh-heredoc-lines.ts";
import type { LocatedFields } from "../../analysis/walk/working-directory-segments.ts";
import { findSshIndex } from "./ssh-command-segments.ts";

export interface SshCall {
  /** The words of the whole command. In `ssh $(cat host) bash` a `$` stands
   *  for the substitution. */
  tokens: readonly string[];
  sshIndex: number;
  stdinFrom: NonNullable<LocatedFields["stdinFrom"]>;
  line: () => CommandLine;
}

/** The calls by the index of the segment that holds their `ssh`. A command
 *  has one call at most: a later `ssh` among its words is an operand. Each
 *  segment is read once. */
export function sshCalls(
  segments: readonly LocatedFields[],
): ReadonlyMap<number, SshCall> {
  const calls = new Map<number, SshCall>();
  for (const parts of commandParts(segments)) {
    const owner = parts.find(
      (at) => findSshIndex(segments[at]?.tokens ?? []) >= 0,
    );
    if (owner === undefined) continue;
    const [first] = parts;
    const end = (parts.at(-1) ?? first) + 1;
    calls.set(owner, {
      ...joinedCall(parts.flatMap((at) => segments[at] ?? [])),
      line: () => segments.slice(first, end),
    });
  }
  return calls;
}

function joinedCall(parts: readonly LocatedFields[]): Omit<SshCall, "line"> {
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
