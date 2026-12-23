// The words and redirections of each ssh a command runs, also where the lexer ended its segment at the parenthesis of a substitution.

import { COMPOUND_STARTS } from "../../analysis/shell/command-header.ts";
import type { CommandLine } from "../../analysis/ssh/ssh-heredoc-lines.ts";
import type { LocatedFields } from "../../analysis/walk/working-directory-segments.ts";
import { findSshIndex } from "./ssh-command-segments.ts";

export interface SshCall {
  /** The words of the whole command. In `ssh $(cat host) bash` a `$` stands
   *  for the substitution. */
  tokens: readonly string[];
  sshIndex: number;
  /** The words without those that may be the rest of a redirection target
   *  (`> out-$(date).log`), when there are any. */
  fewerTokens?: readonly string[];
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
  const fewer: string[] = [];
  let dropped = false;
  for (const [at, part] of parts.entries()) {
    appendWords(tokens, part.tokens);
    const inTarget = at > 0 && endsInTarget(parts[at - 1]);
    appendWords(fewer, inTarget ? part.tokens.slice(1) : part.tokens);
    dropped ||= inTarget && part.tokens.length > 0;
  }
  return {
    tokens,
    sshIndex: findSshIndex(tokens),
    ...(dropped ? { fewerTokens: fewer } : {}),
    stdinFrom: parts.flatMap(({ stdinFrom }) => stdinFrom ?? []),
  };
}

/** Whether the substitution after `part` is in the target of a redirection: in
 *  a word of the command it leaves a `$` at the end. */
function endsInTarget(part: LocatedFields | undefined): boolean {
  return part?.tokens.at(-1)?.endsWith("$") !== true;
}

/** `$(user)@h` is one word. */
function appendWords(tokens: string[], words: readonly string[]): void {
  for (const [index, word] of words.entries()) {
    if (index === 0 && word.startsWith("@") && tokens.length > 0)
      tokens.push(`${tokens.pop()}${word}`);
    else tokens.push(word);
  }
}

/** The indexes of the segments of each command, in order. A substitution in a
 *  command is a command of its own. */
function commandParts(
  segments: readonly LocatedFields[],
): [number, ...number[]][] {
  const next = continuations(segments);
  const continued = new Set(next.values());
  const commands: [number, ...number[]][] = [];
  for (const start of segments.keys()) {
    if (continued.has(start)) continue;
    const parts: [number, ...number[]] = [start];
    for (let at = next.get(start); at !== undefined; at = next.get(at))
      parts.push(at);
    commands.push(parts);
  }
  return commands;
}

/** For each segment that ends in a substitution, the segment after it that
 *  goes on with the same command. In `f() { ssh h; }` and `case x in (a) ssh h`
 *  a new command starts there. */
function continuations(
  segments: readonly LocatedFields[],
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
