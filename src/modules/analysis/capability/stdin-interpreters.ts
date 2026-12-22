// Whether a command is an interpreter that runs the code on its stdin, directly or through `docker exec` and the like.

import { shellBasename } from "../shell/shell-lexer.ts";
import { shellReadsStdin } from "../shell/shell-script-readers.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import { interpreterFamily } from "../walk/executable-family.ts";
import { interpreterReadsStdin } from "../walk/interpreter-stdin.ts";

const SHELLS: ReadonlySet<string> = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "ash",
]);

/** Per interpreter, the options `interpreterReadsStdin` passes over although
 *  stdin is not run as code: those that print something and exit, and inline
 *  code given in a cluster (`-ne`). */
const NOT_FROM_STDIN: ReadonlyMap<string, RegExp> = new Map([
  ["python", /^-(?:[?hV]|[bBdEiIOPqsSuvx]+[cmhV])|^--help/],
  ["node", /^-h$|^--(?:check|completion-bash|test|v8-options)$/],
  ["ruby", /^-(?:[hv]|[acdlnpsSwW\d]*e)|^--copyright$/],
  ["perl", /^-(?:[?hvV]|[acflnpsStTuUwWX\d]*[eE])/],
]);

const CONTAINER_TOOLS: ReadonlySet<string> = new Set([
  "docker",
  "podman",
  "kubectl",
]);

/** The options of those tools' `exec` that take the next word as a value. */
const CONTAINER_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  "-e",
  "--env",
  "--env-file",
  "-u",
  "--user",
  "-w",
  "--workdir",
  "--detach-keys",
  "--index",
  "-c",
  "--container",
  "-n",
  "--namespace",
  "--context",
  "--pod-running-timeout",
]);

/** Whether `words`, one command without its wrappers, runs its stdin as code. */
export function runsStdinAsCode(words: readonly ShellToken[]): boolean {
  return interpreterRunsStdin(words.slice(containerCommandIndex(words)));
}

function interpreterRunsStdin(words: readonly ShellToken[]): boolean {
  const [first, ...rest] = words;
  if (first === undefined) return false;
  const family = interpreterFamily(shellBasename(first.value));
  if (SHELLS.has(family)) return shellReadsStdin(words);
  const excluded = NOT_FROM_STDIN.get(family);
  if (excluded === undefined) return false;
  // The reader looks the interpreter up by name: give it the family's.
  const named = [{ ...first, value: family }, ...rest];
  return interpreterReadsStdin(named) && !hasOption(rest, excluded);
}

/** Whether an option before the first operand or `-` matches. */
function hasOption(words: readonly ShellToken[], option: RegExp): boolean {
  const end = words.findIndex(({ value }) => !/^-./.test(value));
  return words
    .slice(0, end < 0 ? undefined : end)
    .some(({ value }) => option.test(value));
}

/** Where the command inside the container starts: after `--` for kubectl,
 *  otherwise after `exec`, its options and the container's name. 0 when
 *  `words` are not such an `exec`. */
function containerCommandIndex(words: readonly ShellToken[]): number {
  const tool = shellBasename(words[0]?.value ?? "");
  if (!CONTAINER_TOOLS.has(tool)) return 0;
  const exec = words.findIndex(({ value }) => value === "exec");
  if (exec < 0) return 0;
  const separator = words.findIndex(
    ({ value }, index) => index > exec && value === "--",
  );
  if (tool === "kubectl" && separator >= 0) return separator + 1;
  let index = exec + 1;
  while (words[index]?.value.startsWith("-"))
    index += CONTAINER_VALUE_OPTIONS.has(words[index]?.value ?? "") ? 2 : 1;
  return index + 1;
}
