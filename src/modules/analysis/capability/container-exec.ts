// The command that `docker exec`, `podman exec` or `kubectl exec` runs inside a container.

import { shellBasename } from "../shell/shell-lexer.ts";
import type { ShellToken } from "../shell/shell-token.ts";

interface ExecOptions {
  /** The letters and long options that take a value. */
  valueLetters: string;
  valueOptions: ReadonlySet<string>;
  /** The command runs in the background, without stdin. */
  detaches?: RegExp;
  /** The option takes the place of the container's name. */
  namesContainer?: RegExp;
}

const ENGINE_VALUE_OPTIONS = [
  "--env",
  "--env-file",
  "--user",
  "--workdir",
  "--detach-keys",
];
const DETACH = /^--detach(?:=true)?$|^-[^-]*d/;

/** From the `exec` help of each tool; docker's also covers `docker compose`. */
const EXEC_OPTIONS: ReadonlyMap<string, ExecOptions> = new Map([
  [
    "docker",
    {
      valueLetters: "euw",
      valueOptions: new Set([...ENGINE_VALUE_OPTIONS, "--index"]),
      detaches: DETACH,
    },
  ],
  [
    "podman",
    {
      valueLetters: "euw",
      valueOptions: new Set([...ENGINE_VALUE_OPTIONS, "--preserve-fds"]),
      detaches: DETACH,
      namesContainer: /^--latest$|^-[^-]*l/,
    },
  ],
  [
    "kubectl",
    {
      valueLetters: "cfnsv",
      // `kubectl options` lists those after the first three.
      valueOptions: new Set([
        "--container",
        "--filename",
        "--pod-running-timeout",
        "--as",
        "--as-group",
        "--as-uid",
        "--as-user-extra",
        "--cache-dir",
        "--certificate-authority",
        "--client-certificate",
        "--client-key",
        "--cluster",
        "--context",
        "--kubeconfig",
        "--kuberc",
        "--log-flush-frequency",
        "--namespace",
        "--password",
        "--profile",
        "--profile-output",
        "--request-timeout",
        "--server",
        "--tls-server-name",
        "--token",
        "--user",
        "--username",
        "--v",
        "--vmodule",
      ]),
    },
  ],
]);

/** The words of the command inside the container: none when it gets no
 *  stdin, and `words` themselves when they are not such an `exec`. */
export function containerCommand(
  words: readonly ShellToken[],
): readonly ShellToken[] {
  const options = EXEC_OPTIONS.get(shellBasename(words[0]?.value ?? ""));
  const exec = words.findIndex(({ value }) => value === "exec");
  if (options === undefined || exec < 0) return words;
  const { end, detached, named } = scanOptions(words, exec + 1, options);
  if (detached) return [];
  if (named) return words.slice(end);
  // kubectl also takes options after the pod's name.
  const start = options.detaches
    ? end + 1
    : scanOptions(words, end + 1, options).end;
  return words.slice(words[start]?.value === "--" ? start + 1 : start);
}

function scanOptions(
  words: readonly ShellToken[],
  from: number,
  options: ExecOptions,
): { end: number; detached: boolean; named: boolean } {
  let end = from;
  let detached = false;
  let named = false;
  for (;;) {
    const word = words[end]?.value ?? "";
    if (!word.startsWith("-") || word === "--") return { end, detached, named };
    const { flags, takesNext } = readOption(word, options);
    detached ||= options.detaches?.test(flags) === true;
    named ||= options.namesContainer?.test(flags) === true;
    end += takesNext ? 2 : 1;
  }
}

/** An option word up to its first letter with a value, and whether that value
 *  is the next word: it is unless the word goes on after the letter. */
function readOption(
  word: string,
  { valueLetters, valueOptions }: ExecOptions,
): { flags: string; takesNext: boolean } {
  if (word.startsWith("--"))
    return { flags: word, takesNext: valueOptions.has(word) };
  const at = [...word].findIndex((letter) => valueLetters.includes(letter));
  if (at < 0) return { flags: word, takesNext: false };
  return { flags: word.slice(0, at), takesNext: at === word.length - 1 };
}
