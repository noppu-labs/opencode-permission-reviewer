// The files that the redirections of a command write.

import type { Redirection } from "../capability/models/capability-types.ts";

const READS_INPUT = /^\d*(?:<|<<-?|<<<|<&)$/;
const COPIES_DESCRIPTOR = /^\d*>&$/;
const DISCARDS = /^\/dev\/(?:null|stdout|stderr|tty)$/;
const PLAIN_FULL_PATH = /^(?:~\/|\/(?!dev\/|proc\/))[\w.+@%,=:/-]+$/;

/** The file a redirection writes: none for an input, a descriptor or a
 *  device that keeps nothing. Undefined when its name is not a plain full path. */
function outputOf(redirection: Redirection): readonly string[] | undefined {
  const { operator, target, quoted } = redirection;
  if (READS_INPUT.test(operator)) return [];
  if (COPIES_DESCRIPTOR.test(operator) && /^(?:\d+|-)$/.test(target)) return [];
  if (DISCARDS.test(target)) return [];
  if (!PLAIN_FULL_PATH.test(target)) return undefined;
  return quoted && target.startsWith("~") ? undefined : [target];
}

/** The files that `redirections` write, or undefined when the name of one is
 *  not a plain full path. */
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
