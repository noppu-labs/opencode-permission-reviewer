// Keeping what the heredoc bodies of a command string run and are read as.

import { keepBodyCommands } from "./heredoc-body-collector.ts";
import type { BodyCommands } from "./heredoc-body-commands.ts";
import { sanitizedText } from "./heredoc-sanitized.ts";
import { feedsOf, keepBodyScripts } from "./heredoc-scripts.ts";

/** A shell or ssh word in a string: without one, no command in it reads a
 *  script from a heredoc. */
const SCRIPT_READER = /\b(?:sh|bash|zsh|dash|ksh|ash|mksh|ssh|busybox)\b/;

/** Keeps the commands the heredoc bodies of command string `text` run, and
 *  the string itself when it holds a heredoc and a word that may read it as
 *  a script, for the check of what its commands read from the heredoc.
 *  Returns whether the string holds a heredoc of its own, which one inside a
 *  double-quoted substitution or a nested string is not. Always false without
 *  `bodies`. */
export function keepStringBodies(
  bodies: BodyCommands | undefined,
  text: string,
): boolean {
  if (bodies === undefined || !text.includes("<<")) return false;
  const read = sanitizedText(text);
  keepBodyCommands(
    bodies,
    read.bodyCommands,
    read.bodyUnresolved,
    read.delimiterShellDependent,
  );
  keepBodyScripts(bodies, read.scripts);
  if (read.scripts.size > 0 && SCRIPT_READER.test(read.text))
    feedsOf(bodies).commands.push(text);
  return read.scripts.size > 0;
}
