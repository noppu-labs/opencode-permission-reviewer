// Which paths of redirected files are looked up, and which are written out in the evidence and the audit.

import { evidenceJson } from "../../../utils/evidence-json.ts";
import { redactSecrets } from "../../../utils/redact.ts";

const PLAIN: string = String.raw`\p{L}\p{M}\p{N} ._\-/+@%,`;
/** zsh reads a `=` at the start as the name of a command. */
const PLAIN_PATH = new RegExp(`^(?!=)[${PLAIN}=:]+$`, "u");
/** What is written out: a path that may hold globs, a `~` and variables by
 *  their name, and no word that looks like an option. */
const SHOWN_PATH = new RegExp(
  `^(?!(?:.*[ /])?--?\\w)(?:[${PLAIN}~*[\\]]|\\$\\w){1,1024}$`,
  "u",
);

/** Whether every shell takes the path as it is written. macOS opens none of
 *  1,024 bytes or more. */
export function isPlainPath(path: string): boolean {
  return PLAIN_PATH.test(path) && Buffer.byteLength(path) < 1_024;
}

/** Gives a path back when the command holds it too in the form the reviewer
 *  gets, so that nothing is written out that the command does not show. */
export function shownIn(command: string): (path: string) => string {
  // The time of the redaction grows with the square of the longest word. With
  // a very long one no path is written out. The escaped text is measured, as it
  // is redacted too and a line break or a tab is no space there.
  const words = JSON.stringify(command).slice(1, -1).split(/\s/);
  const slow = words.some(({ length }) => length > 1_024);
  // An escape counts as a gap, not as letters of a name.
  const redacted = slow
    ? ""
    : evidenceJson(command).replaceAll(/\\(?:u[\da-f]{4}|.)/g, "\n");
  return (path: string): string =>
    SHOWN_PATH.test(path) &&
    redacted.includes(path) &&
    redactSecrets(path) === path
      ? path
      : "<not shown>";
}
