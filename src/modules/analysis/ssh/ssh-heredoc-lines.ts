// Which commands are lines of a heredoc body that an ssh sends to the far side.

import { extractHeredocs } from "../capability/heredoc/heredoc-extractor.ts";
import { withScanBudget } from "../capability/heredoc/heredoc-scan-budget.ts";
import { separatePlaceholders } from "../capability/heredoc/heredoc-scripts.ts";
import { lexSegments } from "../shell/shell-scanner.ts";
import {
  type CommandSegment,
  type DirectorySegment,
  directorySegment,
} from "../walk/command-segments.ts";
import { heredocBodies } from "./heredoc-readers.ts";

/** The segments of one command, with those of the substitutions in it. */
export type CommandLine = readonly (Pick<CommandSegment, "tokens"> &
  Pick<DirectorySegment, "stdinFrom">)[];

/** Bodies inside one another that are looked into. */
const MAX_DEPTH = 8;

/** Tells, for the commands of `command`, which run on the far side only. A
 *  line that is also written outside those bodies, in one that another command
 *  reads (`bash <<E`), or in a substitution that the local shell expands in a
 *  body, is not one of them. */
export function sentLines(command: string): (line: CommandLine) => boolean {
  if (!command.includes("<<")) return () => false;
  const found: LocalText = { lines: [], texts: new Set(), someSent: false };
  withScanBudget(command.length, () => addLocal(command, found, 0));
  if (!found.someSent) return () => false;
  const local = found.lines.join("");
  return (line: CommandLine) => !local.includes(keyOf(line));
}

interface LocalText {
  /** The keys of the texts that run here. */
  lines: string[];
  texts: Set<string>;
  someSent: boolean;
}

/** Adds what runs here of `text`: its own commands and, of its heredocs, the
 *  bodies that are read here and the substitutions that are expanded here. */
function addLocal(text: string, found: LocalText, depth: number): void {
  if (found.texts.has(text)) return;
  found.texts.add(text);
  const { sanitizedCommand, scripts, bodyCommands } = extractHeredocs(text);
  const segments = lexSegments(separatePlaceholders(sanitizedCommand), {
    tokensRemaining: Number.POSITIVE_INFINITY,
    substitutions: "skip",
  });
  found.lines.push(keyOf(segments.map(directorySegment)));
  const { local, someSent } = heredocBodies(segments);
  found.someSent ||= someSent;
  const inner = [
    ...bodyCommands,
    ...[...local].flatMap((body) => scripts.get(body) ?? []),
  ];
  if (depth < MAX_DEPTH)
    for (const one of inner) addLocal(one, found, depth + 1);
  else found.someSent ||= inner.length > 0;
}

/** One line for each segment, so that the key of a command is found in the
 *  key of the text that holds it. */
function keyOf(line: CommandLine): string {
  const keys = line.map(({ tokens, stdinFrom }) =>
    JSON.stringify([tokens, stdinFrom]),
  );
  return `\n${keys.join("\n")}\n`;
}
