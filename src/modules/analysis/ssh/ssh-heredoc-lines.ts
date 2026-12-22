// Which segments of a command are lines of a heredoc body that an ssh sends to the far side.

import { extractHeredocs } from "../capability/heredoc/heredoc-extractor.ts";
import { withScanBudget } from "../capability/heredoc/heredoc-scan-budget.ts";
import { separatePlaceholders } from "../capability/heredoc/heredoc-scripts.ts";
import { shellBasename } from "../shell/shell-lexer.ts";
import { STDIN_SCRIPT_SHELLS } from "../shell/shell-lexer-tables.ts";
import { heredocPlaceholders } from "../shell/shell-redirections.ts";
import { lexSegments } from "../shell/shell-scanner.ts";
import type { ShellSegment } from "../shell/shell-token.ts";
import {
  type CommandSegment,
  type DirectorySegment,
  directorySegment,
  directorySegments,
} from "../walk/command-segments.ts";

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
      names(segment, isSsh) ||
      (pipedOn && nextIsSsh && !names(segment, isShell));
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

const isSsh = (program: string): boolean => program === "ssh";
const isShell = (program: string): boolean => STDIN_SCRIPT_SHELLS.has(program);

function names(
  { tokens }: ShellSegment,
  matches: (program: string) => boolean,
): boolean {
  return tokens.some(({ value }) => matches(shellBasename(value)));
}

function keyOf({ tokens, stdinFrom }: SegmentText): string {
  return JSON.stringify([tokens, stdinFrom]);
}
