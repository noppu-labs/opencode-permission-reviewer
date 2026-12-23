// The files that the redirections of a command write.

import type { Redirection } from "../capability/models/capability-types.ts";

// zsh takes a number of two digits before an operator for a word.
const READS_FILE = /^\d?<$/;
const COPIES_DESCRIPTOR = /^\d?[<>]&$/;
const WRITES_FILE = /^(?:\d?(?:>>?|>\||>&)|&>>?)$/;
/** A descriptor, or `-` for none. bash runs what is glued to the `-`. */
const DESCRIPTOR = /^(?:\d+|-)$/;
const DISCARDS = /^\/dev\/(?:null|stdout|stderr|tty)$/;
/** Files in the temporary directory, where no tool or setting is looked up. A
 *  name that starts with a dot, such as `..` or `.git`, does not count. */
const TEMPORARY_FILE = /^(?:\/private)?\/tmp(?:\/[\w+@%,=:-][\w.+@%,=:-]*)+$/;

/** The file a redirection writes: none for an input, a descriptor or a
 *  device that keeps nothing. Undefined when it is another file. */
function outputOf(redirection: Redirection): readonly string[] | undefined {
  const { operator, target, quoted } = redirection;
  if (READS_FILE.test(operator)) return [];
  if (COPIES_DESCRIPTOR.test(operator) && DESCRIPTOR.test(target))
    return quoted ? undefined : [];
  if (!WRITES_FILE.test(operator)) return undefined;
  if (DISCARDS.test(target)) return [];
  return TEMPORARY_FILE.test(target) ? [target] : undefined;
}

/** The temporary files that `redirections` write, or undefined when they
 *  write another file. */
export function outputsOf(
  redirections: readonly Redirection[],
): readonly string[] | undefined {
  const outputs: string[] = [];
  for (const redirection of redirections) {
    const written = outputOf(redirection);
    if (written === undefined) return undefined;
    outputs.push(...written);
  }
  return outputs;
}
