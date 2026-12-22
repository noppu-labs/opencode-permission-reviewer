// The words and redirections of one ssh, also where the lexer ended its segment at the parenthesis of a substitution.

import type { ShellCommandSegmentWithDirectory } from "../../analysis/walk/working-directory-segments.ts";

export type SshCall = Pick<ShellCommandSegmentWithDirectory, "tokens"> & {
  stdinFrom: NonNullable<ShellCommandSegmentWithDirectory["stdinFrom"]>;
};

/** Substitutions followed in one call. Each ssh of a command reads the rest of
 *  its own call, so without a limit a long one is read once per ssh. */
const MAX_SUBSTITUTIONS = 32;

/** The ssh of `segments[index]`. In `ssh $(cat host) bash < p.sh` a `$`
 *  stands for the substitution. */
export function sshCall(
  segments: readonly ShellCommandSegmentWithDirectory[],
  index: number,
): SshCall {
  const tokens: string[] = [];
  const stdinFrom: SshCall["stdinFrom"][number][] = [];
  let at: number | undefined = index;
  for (let count = 0; at !== undefined; count += 1) {
    if (count > MAX_SUBSTITUTIONS) {
      // What follows may redirect a file.
      stdinFrom.push({ kind: "unnamed" });
      break;
    }
    const segment = segments[at];
    const [first, ...rest] = segment?.tokens ?? [];
    // `$(user)@h` is one word.
    if (first?.startsWith("@") && tokens.length > 0)
      tokens.push(`${tokens.pop()}${first}`, ...rest);
    else if (first !== undefined) tokens.push(first, ...rest);
    stdinFrom.push(...(segment?.stdinFrom ?? []));
    at = continuation(segments, at);
  }
  return { tokens, stdinFrom };
}

/** The segment after the substitution that `segments[index]` ends in, when it
 *  goes on with the same command. */
function continuation(
  segments: readonly ShellCommandSegmentWithDirectory[],
  index: number,
): number | undefined {
  if (segments[index]?.endedBy !== "(") return;
  let depth = 0;
  for (const [offset, { endedBy }] of segments.slice(index).entries()) {
    if (endedBy === "(") depth += 1;
    if (endedBy === ")") depth -= 1;
    if (depth > 0) continue;
    const next = index + offset + 1;
    return segments[next]?.preceding === ")" ? next : undefined;
  }
  return;
}
