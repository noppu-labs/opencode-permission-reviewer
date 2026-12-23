// Whether an ssh sends its stdin to the far side, as far as its own words tell before the remote command is read.

import { endsExpansion, mayBeSplit } from "./ssh-expansions.ts";
import { isSshCommand, stdinRoute } from "./ssh-stdin-options.ts";
import { LITERAL_SSH_READING, readSshArguments } from "./ssh-value-options.ts";

/** `reaches`: ssh sends its stdin to the far side. `undefined` when it is not
 *  known to get any: it may be an operand, or it follows a wrapper that is not
 *  known or that may keep stdin (`xargs`). `runs`: the far side runs it as code.
 *  `false` only where ssh is known to drop it, `undefined` when the reading does
 *  not tell. */
export type SshStdinUse =
  | { reaches: true; runs: true | undefined }
  | { reaches: false; runs: false }
  | { reaches: undefined; runs: undefined };

/** What the words of an ssh tell of its stdin before the remote command is
 *  read. `remote` is set when that decides whether it runs. */
export function stdinReach(
  words: readonly string[],
  sshIndex: number,
): { use: SshStdinUse; remote?: string } {
  if (!isSshCommand(words, sshIndex))
    return { use: { reaches: undefined, runs: undefined } };
  const start = sshIndex + 1;
  const { remoteCommand = words.length } = readSshArguments(
    words,
    start,
    LITERAL_SSH_READING,
  );
  if (
    words.slice(start, remoteCommand).some(mayBeSplit) ||
    words.slice(remoteCommand).some(endsExpansion)
  )
    return { use: { reaches: true, runs: true } };
  const route = stdinRoute(words, start);
  if (route === "nowhere") return { use: { reaches: false, runs: false } };
  const use = { reaches: true, runs: undefined } as const;
  return route === "address"
    ? { use }
    : { use, remote: words.slice(remoteCommand).join(" ") };
}
