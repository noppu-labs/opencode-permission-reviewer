// Whether a local command runs its stdin, reads it, or may give it to an ssh.

import {
  INTERPRETERS,
  READ_ONLY_TOOLS,
} from "../capability/bash-command-tables.ts";
import { sudoStartsShell } from "../capability/login-shells.ts";
import { runsStdinAsCode } from "../capability/stdin-interpreters.ts";
import { analyzeSegmentRedirections } from "../shell/shell-effective-commands.ts";
import { shellBasename } from "../shell/shell-lexer.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import { interpreterFamily } from "../walk/executable-family.ts";
import type { PeeledHead } from "../walk/walk-sink.ts";
import { commandInside, MAX_INSIDE } from "./ssh-stdin-reader.ts";

/** What a command does with its stdin: runs it here, reads it here and may
 *  pass it on, or gives it to an ssh, which includes every command that is not
 *  known to do one of the others. */
type Use = "runs" | "reads" | "sends";

const isSsh = ({ value }: ShellToken): boolean =>
  shellBasename(value) === "ssh";

/** The use of the last command that `words` start. A word named ssh may be
 *  only an operand (`bash -s ssh`), but after a program that is not known it
 *  is taken for the command. */
export function stdinUse(words: readonly ShellToken[], depth = 0): Use {
  const heads: PeeledHead[] = [];
  const { truncated } = analyzeSegmentRedirections(
    { tokens: [...words] },
    undefined,
    heads,
  );
  const here = heads.filter(({ remote }) => !remote);
  const last = here.at(-1);
  if (truncated || last === undefined || here.some(startsOrMayStartSsh))
    return "sends";
  const command = last.tokens.slice(last.index);
  const inside = commandInside(command);
  if (inside !== undefined)
    return depth < MAX_INSIDE ? stdinUse(inside, depth + 1) : "sends";
  if (runsStdinAsCode(command) || sudoStartsShell(last)) return "runs";
  return readsHere(last.head) ? "reads" : "sends";
}

/** An interpreter with a script or code of its own may start its arguments:
 *  `bash retry.sh ssh h bash`. A last word ssh has no host to go to. */
function startsOrMayStartSsh({ head, tokens, index }: PeeledHead): boolean {
  if (head === "ssh") return true;
  if (!INTERPRETERS.has(interpreterFamily(head))) return false;
  const command = tokens.slice(index);
  return command.slice(1, -1).some(isSsh) && !runsStdinAsCode(command);
}

function readsHere(head: string): boolean {
  return (
    INTERPRETERS.has(interpreterFamily(head)) ||
    (READ_ONLY_TOOLS.has(head) && head !== "find") ||
    head === "tee"
  );
}
