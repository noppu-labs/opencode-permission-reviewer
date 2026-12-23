// Which heredoc bodies of a command stay with a local reader, and whether an ssh or a command that is not known gets one.

import { COMPOUND_STARTS } from "../shell/command-header.ts";
import { heredocPlaceholders } from "../shell/shell-redirections.ts";
import type { ShellSegment, ShellToken } from "../shell/shell-token.ts";
import {
  type CommandSegment,
  directorySegment,
} from "../walk/command-segments.ts";
import { commandParts } from "./split-commands.ts";
import { stdinUse } from "./stdin-use.ts";

export interface HeredocBodies {
  /** The placeholders of the bodies that are read here. */
  local: ReadonlySet<string>;
  /** Whether another body may go to an ssh. */
  someSent: boolean;
}

const GROUP_ENDS: ReadonlySet<string> = new Set(["}", "done", "fi", "esac"]);

/** A command that has a heredoc or gets its stdin from a pipe. */
interface Reader {
  words: readonly ShellToken[];
  /** The first and last of its segments. */
  first: number;
  last: number;
  bodies: readonly string[];
  isPiped: boolean;
}

/** What is known of the pipelines while the commands are read from the last to
 *  the first. */
interface Flow {
  /** The segments inside a substitution. */
  substituted: ReadonlySet<number>;
  /** The first segments of the commands that send on what a pipe gives them. */
  sending: Set<number>;
  /** What a group writes is sent on. Where the group starts is not looked up,
   *  so this holds for every command before its end. */
  groupSends: boolean;
}

/** Follows each body to its reader and on through the pipeline. */
export function heredocBodies(lexed: readonly ShellSegment[]): HeredocBodies {
  const segments = lexed.map(directorySegment);
  const flow: Flow = {
    substituted: inSubstitution(segments),
    sending: new Set(),
    groupSends: false,
  };
  const local = new Set<string>();
  let someSent = false;
  for (const reader of readersOf(lexed, segments).reverse()) {
    const sends = sendsStdin(reader, lexed[reader.last], flow);
    if (!sends) for (const body of reader.bodies) local.add(body);
    someSent ||= sends && reader.bodies.length > 0;
    if (reader.isPiped && (sends || opensGroup(segments[reader.first])))
      noteSending(reader.first, segments, flow);
  }
  return { local, someSent };
}

/** Whether an ssh may get the stdin of a command, itself or through what the
 *  command writes. */
function sendsStdin(
  { words, first, last }: Reader,
  lastSegment: ShellSegment | undefined,
  { groupSends, substituted, sending }: Flow,
): boolean {
  const use = stdinUse(words);
  if (use !== "reads") return use === "sends";
  return (
    groupSends ||
    substituted.has(first) ||
    sending.has(last + 1) ||
    opensOutput(lastSegment)
  );
}

function noteSending(
  first: number,
  segments: readonly CommandSegment[],
  flow: Flow,
): void {
  flow.sending.add(first);
  flow.groupSends ||= endsGroup(segments[first - 1]);
}

function readersOf(
  lexed: readonly ShellSegment[],
  segments: readonly CommandSegment[],
): Reader[] {
  return commandParts(segments)
    .map((parts) => {
      const [first] = parts;
      const words = parts.flatMap((at) => lexed[at]?.tokens ?? []);
      return {
        words,
        first,
        last: parts.at(-1) ?? first,
        bodies: heredocPlaceholders(words).filter((body) => body !== undefined),
        isPiped: isPiped(segments[first]),
      };
    })
    .filter((reader) => reader.isPiped || reader.bodies.length > 0);
}

/** The segments inside a substitution. What they write goes to a command that
 *  is not followed. */
function inSubstitution(
  segments: readonly CommandSegment[],
): ReadonlySet<number> {
  const inside = new Set<number>();
  const open: boolean[] = [];
  for (const [index, { tokens, endedBy }] of segments.entries()) {
    const within = open.at(-1) ?? false;
    if (within) inside.add(index);
    if (endedBy === "(") open.push(within || tokens.length > 0);
    else if (endedBy === ")") open.pop();
  }
  return inside;
}

function isPiped(segment: CommandSegment | undefined): boolean {
  return segment?.preceding === "|" || segment?.preceding === "|&";
}

function opensGroup(segment: CommandSegment | undefined): boolean {
  return COMPOUND_STARTS.has(segment?.tokens[0] ?? "(");
}

function endsGroup(segment: CommandSegment | undefined): boolean {
  return segment?.endedBy === ")" || GROUP_ENDS.has(segment?.tokens[0] ?? "");
}

/** Whether the lexer ended the segment at the `(` of a `>(cmd)`. */
function opensOutput(segment: ShellSegment | undefined): boolean {
  return (
    segment?.endedBy === "(" &&
    segment.tokens.at(-1)?.raw.endsWith(">") === true
  );
}
