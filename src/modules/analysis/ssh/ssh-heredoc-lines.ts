// Which segments of a command are lines of a heredoc body that an ssh sends to the far side.

import {
  INTERPRETERS,
  READ_ONLY_TOOLS,
} from "../capability/bash-command-tables.ts";
import { extractHeredocs } from "../capability/heredoc/heredoc-extractor.ts";
import { withScanBudget } from "../capability/heredoc/heredoc-scan-budget.ts";
import { separatePlaceholders } from "../capability/heredoc/heredoc-scripts.ts";
import { sudoStartsShell } from "../capability/login-shells.ts";
import { runsStdinAsCode } from "../capability/stdin-interpreters.ts";
import { analyzeSegmentRedirections } from "../shell/shell-effective-commands.ts";
import { shellBasename } from "../shell/shell-lexer.ts";
import { STDIN_SCRIPT_SHELLS } from "../shell/shell-lexer-tables.ts";
import { heredocPlaceholders } from "../shell/shell-redirections.ts";
import { lexSegments } from "../shell/shell-scanner.ts";
import type { ShellSegment, ShellToken } from "../shell/shell-token.ts";
import {
  type CommandSegment,
  type DirectorySegment,
  directorySegment,
  directorySegments,
} from "../walk/command-segments.ts";
import { interpreterFamily } from "../walk/executable-family.ts";
import type { PeeledHead } from "../walk/walk-sink.ts";
import { commandInside, MAX_INSIDE } from "./ssh-stdin-reader.ts";

type SegmentText = Pick<CommandSegment, "tokens"> &
  Pick<DirectorySegment, "stdinFrom">;

/** Tells, for the segments of `command`, which run on the far side only. A
 *  line that is also written outside those bodies, in one that another command
 *  reads (`bash <<E`), or in a substitution that the local shell expands in a
 *  body, is not one of them. */
export function sentLines(command: string): (segment: SegmentText) => boolean {
  if (!command.includes("<<")) return () => false;
  return withScanBudget(command.length, () => {
    const { sanitizedCommand, scripts, bodyCommands } =
      extractHeredocs(command);
    const segments = lexSegments(separatePlaceholders(sanitizedCommand), {
      tokensRemaining: Number.POSITIVE_INFINITY,
      substitutions: "skip",
    });
    const { sent, kept } = bodies(segments);
    if (sent === 0) return () => false;
    const local = new Set(
      [
        ...segments.map(directorySegment),
        ...[
          ...bodyCommands,
          ...[...kept].flatMap((body) => scripts.get(body) ?? []),
        ].flatMap(directorySegments),
      ].map(keyOf),
    );
    return (segment: SegmentText) => !local.has(keyOf(segment));
  });
}

/** How many bodies go to an ssh, itself or down its pipeline, and the
 *  placeholders of the others. A shell in the pipeline runs its body here. */
function bodies(segments: readonly ShellSegment[]): {
  sent: number;
  kept: ReadonlySet<string>;
} {
  const kept = new Set<string>();
  let sent = 0;
  let nextIsSsh = false;
  let pipedOn = false;
  for (const segment of [...segments].reverse()) {
    const toSsh: boolean =
      isForSsh(segment.tokens) ||
      (pipedOn && nextIsSsh && !segment.tokens.some(isShell));
    const own = heredocPlaceholders(segment.tokens).filter(
      (body) => body !== undefined,
    );
    if (toSsh) sent += own.length;
    else for (const body of own) kept.add(body);
    nextIsSsh = toSsh;
    pipedOn = segment.precededBy === "|" || segment.precededBy === "|&";
  }
  return { sent, kept };
}

const isSsh = ({ value }: ShellToken): boolean =>
  shellBasename(value) === "ssh";
const isShell = ({ value }: ShellToken): boolean =>
  STDIN_SCRIPT_SHELLS.has(shellBasename(value));

/** Whether an ssh gets the stdin of the command `words`. A word named ssh may
 *  be only an operand (`bash -s ssh`), but after a program that is not known
 *  it is taken for the command. */
function isForSsh(words: readonly ShellToken[], depth = 0): boolean {
  if (!words.some(isSsh)) return false;
  const heads: PeeledHead[] = [];
  analyzeSegmentRedirections({ tokens: [...words] }, undefined, heads);
  const here = heads.filter(({ remote }) => !remote);
  const last = here.at(-1);
  if (last === undefined || here.some(startsOrMayStartSsh)) return true;
  const command = last.tokens.slice(last.index);
  const inside = depth < MAX_INSIDE ? commandInside(command) : undefined;
  if (inside !== undefined) return isForSsh(inside, depth + 1);
  return !(readsItself(last.head, command) || sudoStartsShell(last));
}

/** An interpreter with a script or code of its own may start its arguments:
 *  `bash retry.sh ssh h bash`. A last word ssh has no host to go to. */
function startsOrMayStartSsh({ head, tokens, index }: PeeledHead): boolean {
  if (head === "ssh") return true;
  if (!INTERPRETERS.has(interpreterFamily(head))) return false;
  const command = tokens.slice(index);
  return command.slice(1, -1).some(isSsh) && !runsStdinAsCode(command);
}

/** Whether the command reads its stdin itself, once it is known to start no ssh
 *  among its words. */
function readsItself(head: string, command: readonly ShellToken[]): boolean {
  return (
    INTERPRETERS.has(interpreterFamily(head)) ||
    (READ_ONLY_TOOLS.has(head) && head !== "find") ||
    runsStdinAsCode(command)
  );
}

function keyOf({ tokens, stdinFrom }: SegmentText): string {
  return JSON.stringify([tokens, stdinFrom]);
}
