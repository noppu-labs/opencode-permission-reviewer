// Which commands of a text are known to run in the local shell. Others may run on another machine, in a container or in another directory.

import { extractHeredocs } from "../capability/heredoc/heredoc-extractor.ts";
import { withScanBudget } from "../capability/heredoc/heredoc-scan-budget.ts";
import { separatePlaceholders } from "../capability/heredoc/heredoc-scripts.ts";
import {
  heredocPlaceholders,
  normalizeShellRedirections,
} from "../shell/shell-redirections.ts";
import { lexSegments } from "../shell/shell-scanner.ts";
import type { ShellSegment } from "../shell/shell-token.ts";
import {
  type CommandSegment,
  type DirectorySegment,
  directorySegment,
} from "../walk/command-segments.ts";
import { emptyQuotedSubstitutions } from "./quoted-substitutions.ts";

/** The segments of one command, with those of the substitutions in it. */
export type CommandLine = readonly (Pick<CommandSegment, "tokens"> &
  Pick<DirectorySegment, "stdinFrom">)[];

/** How many levels of heredoc bodies inside one another are followed. */
const MAX_DEPTH = 8;
const LOCAL_SHELL = /^(?:\/\S*\/)?(?:ba|z|da|k)?sh$/;
/** Without `-c`, `-o` and `-O`, which take a value. */
const PLAIN_OPTION = /^-(?:-[a-z-]+|(?![A-Za-z]*[Oco])[A-Za-z]+)$/;
const HEREDOC_ON_STDIN = /^0*<<-?$/;
/** A function or an alias, which may have the name of a shell. */
const DEFINITION = /alias|function|\(\s*\)/;
const QUOTING = /\\\n|["'\\]/g;
const MARKER = "<HEREDOC:";

/** Tells whether a command of `command` may run elsewhere: it is not known to
 *  run in the local shell or in a plain shell that reads it from a heredoc. A
 *  line that is also written where it runs here is not one of them. */
export function linesElsewhere(
  command: string,
): (line: CommandLine) => boolean {
  if (command.includes(MARKER)) return () => true;
  const local = new Map<string, string>();
  withScanBudget(command.length, () => addLocal(command, local, 0));
  const keys = [...local.values()].join("");
  return (line: CommandLine) => !keys.includes(keyOf(line));
}

/** Adds the key of each text that runs here: `text` without its heredocs, the
 *  heredocs that a plain local shell reads, and the substitutions that the
 *  local shell expands in any of them. */
function addLocal(
  text: string,
  local: Map<string, string>,
  depth: number,
): void {
  if (local.has(text) || depth > MAX_DEPTH) return;
  const { sanitizedCommand, scripts, bodyCommands } = extractHeredocs(text);
  const readable = emptyQuotedSubstitutions(
    separatePlaceholders(sanitizedCommand),
  );
  const segments = lexSegments(readable, {
    tokensRemaining: Number.POSITIVE_INFINITY,
    substitutions: "skip",
  });
  const line = segments.map(directorySegment);
  const misread =
    line.length > 1 &&
    (holdsUnreadHeredoc(readable) ||
      line.some(({ splitExpansion }) => splitExpansion));
  local.set(text, misread ? "" : keyOf(line));
  if (misread) return;
  const read = DEFINITION.test(sanitizedCommand.replace(QUOTING, ""))
    ? []
    : segments
        .flatMap(readByLocalShell)
        .flatMap((body) => scripts.get(body) ?? []);
  for (const inner of [...bodyCommands, ...read])
    addLocal(inner, local, depth + 1);
}

/** Whether a `<<` in `readable` has lines after it and no marker, so that a
 *  body may be among those lines. */
function holdsUnreadHeredoc(readable: string): boolean {
  if (!readable.includes("\n")) return false;
  const joined = readable.replaceAll("\\\n", "");
  const operators = joined.match(/(?<!<)<<(?!<)/g)?.length ?? 0;
  return operators >= joined.split(MARKER).length;
}

/** The heredocs on the stdin of `segment` when it is a plain local shell. One
 *  with a substitution in its command, where the lexer ends the segment, does
 *  not count: that may be a script. */
function readByLocalShell(segment: ShellSegment): string[] {
  const placeholders = heredocPlaceholders(segment.tokens);
  if (segment.precededBy === ")" || segment.endedBy === "(") return [];
  const { tokens, redirections } = normalizeShellRedirections(segment.tokens);
  const [shell, ...options] = tokens.map(({ value }) => value);
  if (!LOCAL_SHELL.test(shell ?? "")) return [];
  if (!options.every((option) => PLAIN_OPTION.test(option))) return [];
  return placeholders.flatMap((body, at) =>
    HEREDOC_ON_STDIN.test(redirections[at]?.operator ?? "") ? (body ?? []) : [],
  );
}

/** One line for each segment, so that the key of a command is found in the
 *  key of the text that holds it. A word counts up to its `$(`, since those
 *  in quotes are emptied in that text. */
function keyOf(line: CommandLine): string {
  const keys = line.map(({ tokens, stdinFrom }) =>
    JSON.stringify([tokens, stdinFrom], (_key, value: unknown) =>
      typeof value === "string" ? value.replace(/\$\([\s\S]*/, "$(") : value,
    ),
  );
  return `\n${keys.join("\n")}\n`;
}
