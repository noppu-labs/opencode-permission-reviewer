// The words and redirections of each ssh a command runs, also where the lexer ended its segment at the parenthesis of a substitution.

import { COMPOUND_STARTS } from "../../analysis/shell/command-header.ts";
import { SHELL_KEYWORDS } from "../../analysis/shell/shell-lexer-tables.ts";
import type { CommandLine } from "../../analysis/ssh/ssh-heredoc-lines.ts";
import type { LocatedFields } from "../../analysis/walk/working-directory-segments.ts";
import { findSshIndex } from "./ssh-command-segments.ts";

export interface SshCall {
  /** The words of the whole command. In `ssh $(cat host) bash` a `$` stands
   *  for the substitution. A word after one in a redirection target may be the
   *  rest of that target (`> out-$(date).log`), so there is a reading with each
   *  such word and one without, until there are more than `MANY_READINGS`. */
  readings: readonly (readonly string[])[];
  stdinFrom: NonNullable<LocatedFields["stdinFrom"]>;
  line: () => CommandLine;
}

export const MANY_READINGS = 8;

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
  const readings: string[][] = [[]];
  let inTarget = false;
  for (const { tokens, words = tokens } of parts) {
    const both =
      inTarget && words.length > 0 && readings.length <= MANY_READINGS;
    const without = both ? readings.map((reading) => [...reading]) : [];
    for (const reading of readings) appendWords(reading, words);
    for (const reading of without) appendWords(reading, words.slice(1));
    readings.push(...without);
    // In a word of the command, the substitution after it leaves a `$`.
    const restOnly: boolean = inTarget && words.length <= 1;
    inTarget = restOnly || words.at(-1)?.endsWith("$") !== true;
  }
  return {
    readings,
    stdinFrom: parts.flatMap(({ stdinFrom }) => stdinFrom ?? []),
  };
}

/** `$(user)@h` is one word. */
function appendWords(before: string[], words: readonly string[]): void {
  for (const [index, word] of words.entries()) {
    if (index === 0 && word.startsWith("@") && before.length > 0)
      before.push(`${before.pop()}${word}`);
    else before.push(word);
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

/** The index of a segment that ended at a `(`, or a `case` without its `esac`. */
type OpenPart = number | "case";

function noteCase(open: OpenPart[], tokens: readonly string[]): void {
  const head = tokens.find((word) => !SHELL_KEYWORDS.has(word));
  if (head === "case") open.push("case");
  if (head === "esac" && open.at(-1) === "case") open.pop();
}

/** For each segment that ends in a substitution, the segment after it that
 *  goes on with the same command. In `f() { ssh h; }` and `case x in (a) ssh h`
 *  a new command starts there. The `)` of a pattern in a `case` closes nothing. */
function continuations(
  segments: readonly LocatedFields[],
): Map<number, number> {
  const next = new Map<number, number>();
  const open: OpenPart[] = [];
  for (const [index, { tokens, endedBy }] of segments.entries()) {
    noteCase(open, tokens);
    if (endedBy === "(") open.push(index);
    if (endedBy !== ")" || open.at(-1) === "case") continue;
    const start = open.pop();
    const after = segments[index + 1];
    if (
      typeof start === "number" &&
      after?.preceding === ")" &&
      !COMPOUND_STARTS.has(after.tokens[0] ?? "") &&
      segments[start]?.tokens[0] !== "case"
    )
      next.set(start, index + 1);
  }
  return next;
}
