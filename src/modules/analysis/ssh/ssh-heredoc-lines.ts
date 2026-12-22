// Which segments of a command are lines of a heredoc body that an ssh sends to the far side.

import { extractHeredocs } from "../capability/heredoc/heredoc-extractor.ts";
import { withScanBudget } from "../capability/heredoc/heredoc-scan-budget.ts";
import { separatePlaceholders } from "../capability/heredoc/heredoc-scripts.ts";
import { shellBasename } from "../shell/shell-lexer.ts";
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
 *  line that is also written outside those bodies, or in one that another
 *  command reads (`bash <<E`), is not one of them. */
export function sentLines(command: string): (segment: SegmentText) => boolean {
  if (!command.includes("<<")) return () => false;
  return withScanBudget(command.length, () => {
    const { sanitizedCommand, scripts } = extractHeredocs(command);
    const segments = lexSegments(separatePlaceholders(sanitizedCommand), {
      tokensRemaining: Number.POSITIVE_INFINITY,
      substitutions: "skip",
    });
    const { sent, kept } = bodies(segments);
    if (sent === 0) return () => false;
    const local = new Set(
      [
        ...segments.map(directorySegment),
        ...kept
          .flatMap((body) => scripts.get(body) ?? [])
          .flatMap(directorySegments),
      ].map(keyOf),
    );
    return (segment: SegmentText) => !local.has(keyOf(segment));
  });
}

/** How many bodies go to an ssh, itself or down its pipeline, and the
 *  placeholders of the others. */
function bodies(segments: readonly ShellSegment[]): {
  sent: number;
  kept: string[];
} {
  const kept: string[] = [];
  let sent = 0;
  let nextIsSsh = false;
  let pipedOn = false;
  for (const segment of [...segments].reverse()) {
    const toSsh: boolean = namesSsh(segment) || (pipedOn && nextIsSsh);
    const own = heredocPlaceholders(segment.tokens).filter(
      (body) => body !== undefined,
    );
    if (toSsh) sent += own.length;
    else kept.push(...own);
    nextIsSsh = toSsh;
    pipedOn = segment.precededBy === "|" || segment.precededBy === "|&";
  }
  return { sent, kept };
}

function namesSsh({ tokens }: ShellSegment): boolean {
  return tokens.some(({ value }) => shellBasename(value) === "ssh");
}

function keyOf({ tokens, stdinFrom }: SegmentText): string {
  return JSON.stringify([tokens, stdinFrom]);
}
