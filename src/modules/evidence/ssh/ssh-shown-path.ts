// Which paths of redirected files are taken as they are written, and which are written out in the evidence and the audit.

import { redactSecrets } from "../../../utils/redact.ts";

const PLAIN: string = String.raw`\p{L}\p{M}\p{N} ._\-/+@%,`;
/** A path that every shell takes as it is written. zsh reads a `=` at the
 *  start as the name of a command. */
export const PLAIN_PATH = new RegExp(`^(?!=)[${PLAIN}=:]+$`, "u");
/** What is written out: a path that may hold globs, a `~` and variables by
 *  their name, and no word that looks like an option. */
const SHOWN_PATH = new RegExp(
  `^(?!(?:.*[ /])?--?\\w)(?:[${PLAIN}~*[\\]]|\\$\\w)+$`,
  "u",
);
const NOT_SHOWN = "<not shown>";

/** What the `cd` and `pushd` of a command name, for a directory that is not
 *  known. */
export function directoryWords(
  segments: readonly { tokens: readonly string[] }[],
): string {
  return segments
    .flatMap(({ tokens }) => {
      const at = tokens.findIndex((word) => word === "cd" || word === "pushd");
      return at < 0 ? [] : tokens.slice(at + 1);
    })
    .join("/");
}

/** The part of `directory` below what it shares with the session's own. */
export function addedFolders(directory: string, own: string): string {
  const ownSteps = own.split("/");
  const steps = directory.split("/");
  const at = steps.findIndex((step, index) => step !== ownSteps[index]);
  return at < 0 ? "" : steps.slice(at).join("/");
}

/** `path`, when neither it nor `written`, the folders and the path as the
 *  command names them, holds anything to hide. */
export function shownPath(written: string, path: string): string {
  const shown =
    SHOWN_PATH.test(written) &&
    [written, path].every((text) => redactSecrets(text) === text);
  return shown ? path : NOT_SHOWN;
}
