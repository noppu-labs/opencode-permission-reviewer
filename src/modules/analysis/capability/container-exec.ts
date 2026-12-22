// The command that `docker exec`, `podman exec` or `kubectl exec` runs inside a container.

import { shellBasename } from "../shell/shell-lexer.ts";
import type { ShellToken } from "../shell/shell-token.ts";

type ExecOptions = {
  /** The letters and long options that take a value. */
  valueLetters: string;
  valueOptions: ReadonlySet<string>;
} & (
  | {
      kind: "engine";
      /** The option takes the place of the container's name. */
      namesContainer?: RegExp;
    }
  | { kind: "kubectl"; namesContainer?: never }
);

/** Options that hand stdin to the container, and those that run the command
 *  in the background, without it. */
const STDIN = /^--(?:interactive|stdin)$|^-[^-]*i/;
const DETACH = /^--detach$|^-[^-]*d/;
/** The values Go's flags read as false. */
const FALSE = /^(?:0|f|F|false|FALSE|False)$/;

const ENGINE_VALUE_OPTIONS = [
  "--env",
  "--env-file",
  "--user",
  "--workdir",
  "--detach-keys",
];

const DOCKER: ExecOptions = {
  kind: "engine",
  valueLetters: "euw",
  valueOptions: new Set([...ENGINE_VALUE_OPTIONS, "--index"]),
};

/** From the `exec` help of each tool; docker's also covers `docker compose`. */
const EXEC_OPTIONS: ReadonlyMap<string, ExecOptions> = new Map<
  string,
  ExecOptions
>([
  ["docker", DOCKER],
  ["docker-compose", DOCKER],
  [
    "podman",
    {
      kind: "engine",
      valueLetters: "euw",
      valueOptions: new Set([
        ...ENGINE_VALUE_OPTIONS,
        "--cidfile",
        "--preserve-fd",
        "--preserve-fds",
      ]),
      namesContainer: /^--(?:latest|cidfile)$|^-[^-]*l/,
    },
  ],
  [
    "kubectl",
    {
      kind: "kubectl",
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

/** What an `exec` runs inside the container. */
export type ContainerCommand =
  | readonly ShellToken[]
  /** Its command, if any, does not get the stdin of the `exec`. */
  | "no-stdin";

/** `undefined` when `words` are not such an `exec`. Only `docker compose`
 *  hands stdin on without an option that says so. */
export function containerCommand(
  words: readonly ShellToken[],
): ContainerCommand | undefined {
  const tool = shellBasename(words[0]?.value ?? "");
  const options = EXEC_OPTIONS.get(tool);
  const exec = words.findIndex(({ value }) => value === "exec");
  if (options === undefined || exec < 0) return;
  const composes =
    tool === "docker-compose" ||
    words.slice(1, exec).some(({ value }) => value === "compose");
  const scan: ExecScan = {
    end: exec + 1,
    stdin: options.kind === "engine" && composes,
    detached: false,
    named: false,
  };
  scanOptions(words, options, scan);
  if (!scan.named) scan.end += 1;
  // kubectl also takes options after the pod's name.
  if (options.kind === "kubectl") scanOptions(words, options, scan);
  if (scan.detached || !scan.stdin) return "no-stdin";
  const separated = words[scan.end]?.value === "--";
  return words.slice(separated ? scan.end + 1 : scan.end);
}

interface ExecScan {
  end: number;
  stdin: boolean;
  detached: boolean;
  named: boolean;
}

/** Reads the options from `scan.end` on, and moves it past them. */
function scanOptions(
  words: readonly ShellToken[],
  options: ExecOptions,
  scan: ExecScan,
): void {
  for (;;) {
    const word = words[scan.end]?.value ?? "";
    if (!word.startsWith("-") || word === "--") return;
    const { on, off, takesNext } = readOption(word, options);
    scan.stdin = STDIN.test(on) || (scan.stdin && !STDIN.test(off));
    if (options.kind === "engine") scan.detached ||= DETACH.test(on);
    scan.named ||= options.namesContainer?.test(on) === true;
    scan.end += takesNext ? 2 : 1;
  }
}

/** An option word up to its first letter with a value: what it turns on, what
 *  a false value turns off, and whether the next word is its value. */
function readOption(
  word: string,
  { valueLetters, valueOptions }: ExecOptions,
): { on: string; off: string; takesNext: boolean } {
  const [name = "", ...value] = word.split("=");
  const isFalse = !valueOptions.has(name) && FALSE.test(value.join("="));
  if (word.startsWith("--"))
    return {
      on: isFalse ? "" : name,
      off: isFalse ? name : "",
      takesNext: valueOptions.has(word),
    };
  const at = [...name].findIndex((letter) => valueLetters.includes(letter));
  if (at >= 0)
    return {
      on: name.slice(0, at),
      off: "",
      takesNext: at === word.length - 1,
    };
  // `-ti=false` gives the value to its last letter.
  return isFalse
    ? { on: name.slice(0, -1), off: `-${name.slice(-1)}`, takesNext: false }
    : { on: name, off: "", takesNext: false };
}
