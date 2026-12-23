// Which paths of redirected files are looked up, and which are written out in the evidence and the audit.

import { redactSecrets } from "../../../utils/redact.ts";

const PLAIN: string = String.raw`\p{L}\p{M}\p{N} ._\-/+@%,`;
/** A path that every shell takes as it is written, and that is not too long
 *  to open. zsh reads a `=` at the start as the name of a command. */
export const PLAIN_PATH = new RegExp(`^(?!=)[${PLAIN}=:]{1,1024}$`, "u");
/** What is written out: a path that may hold globs, a `~` and variables by
 *  their name, and no word that looks like an option. */
const SHOWN_PATH = new RegExp(
  `^(?!(?:.*[ /])?--?\\w)(?:[${PLAIN}~*[\\]]|\\$\\w){1,1024}$`,
  "u",
);

/** Gives a path back when the redacted command holds it too, so that nothing
 *  is written out that the command does not show. */
export function shownIn(command: string): (path: string) => string {
  // The time of the redaction grows with the square of the longest word. With
  // a very long one no path is written out.
  const slow = command.split(/\s/).some(({ length }) => length > 1_024);
  const redacted = slow ? "" : redactSecrets(command);
  return (path: string): string =>
    SHOWN_PATH.test(path) &&
    redacted.includes(path) &&
    redactSecrets(path) === path
      ? path
      : "<not shown>";
}
