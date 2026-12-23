// What was found in the remote commands of a command's ssh calls, and how much more may be read.

/** What the ssh calls of one command share. Each reading of an ssh, and of the
 *  ones inside it, has a remote command to read, and many have the same one. */
export interface RemoteReads {
  /** Whether a remote command runs its stdin, by depth and text. */
  known: Map<string, true | undefined>;
  /** How many characters may still be read. */
  left: number;
}

/** Characters that a command may read beyond each ssh once. */
const MAX_READ_AGAIN = 30_000;

export function newRemoteReads(): RemoteReads {
  return { known: new Map(), left: MAX_READ_AGAIN };
}

/** Leaves enough to read the remote command of an ssh with these words once. */
export function allowOneRead(
  remotes: RemoteReads,
  words: readonly string[],
): RemoteReads {
  for (const word of words) remotes.left += word.length + 1;
  return remotes;
}
