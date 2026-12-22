// The command that `docker exec`, `podman exec` or `kubectl exec` runs inside a container.

import { shellBasename } from "../shell/shell-lexer.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import {
  EXEC_TOOLS,
  type ExecTool,
  type OptionEffect,
  type OptionTable,
} from "./container-exec-options.ts";

/** The values Go's flags read as false. */
const FALSE = /^(?:0|f|F|false|FALSE|False)$/;

/** What an `exec` runs inside the container. */
export type ContainerCommand =
  | readonly ShellToken[]
  /** Its command, if any, does not get the stdin of the `exec`. */
  | "no-stdin";

/** `undefined` when `words` are not such an `exec`, or when an option before
 *  its command is not a known one. */
export function containerCommand(
  words: readonly ShellToken[],
): ContainerCommand | undefined {
  const start = execOptions(words);
  if (start === undefined) return;
  const { tool } = start;
  const state = newState(tool.attachesStdin === true);
  let end = readOptions(words, start.index, tool.exec, state);
  if (end === undefined) return;
  if (!state["names-container"]) end += 1;
  if (tool.interspersed) end = readOptions(words, end, tool.exec, state);
  if (end === undefined) return;
  if (state.detach || !state.stdin) return "no-stdin";
  return words.slice(words[end]?.value === "--" ? end + 1 : end);
}

/** The tool whose `exec` subcommand `words` call, and the index after it. */
function execOptions(
  words: readonly ShellToken[],
): { tool: ExecTool; index: number } | undefined {
  let tool = EXEC_TOOLS.get(shellBasename(words[0]?.value ?? ""));
  if (tool === undefined) return;
  let index = readOptions(words, 1, tool.global);
  const group = index === undefined ? undefined : words[index]?.value;
  const inside = tool.groups?.get(group ?? "");
  if (index !== undefined && inside !== undefined) {
    tool = inside;
    index = readOptions(words, index + 1, tool.global);
  }
  return index !== undefined && words[index]?.value === "exec"
    ? { tool, index: index + 1 }
    : undefined;
}

/** What the options read so far say. The last one of a kind counts. */
type OptionState = Record<OptionEffect, boolean>;

function newState(stdin: boolean): OptionState {
  return {
    stdin,
    detach: false,
    "names-container": false,
    value: false,
    none: false,
  };
}

/** The index after the options that start at `start`, which it notes in
 *  `state`. `undefined` when one is not in `table`: it may take a value. */
function readOptions(
  words: readonly ShellToken[],
  start: number,
  table: OptionTable,
  state: OptionState = newState(false),
): number | undefined {
  let index = start;
  for (; index < words.length; index += 1) {
    const word = words[index]?.value ?? "";
    if (!word.startsWith("-") || word === "--") return index;
    const read = readOption(word, table, state);
    if (read === undefined) return;
    if (read === "takes-next") index += 1;
  }
  return index;
}

function readOption(
  word: string,
  table: OptionTable,
  state: OptionState,
): "whole" | "takes-next" | undefined {
  const { options, value } = splitOption(word);
  for (const [at, option] of options.entries()) {
    const effect = table.get(option);
    if (effect === undefined) return;
    const isLast = at === options.length - 1;
    // `-ti=false` gives the value to its last letter.
    state[effect] = !isLast || !FALSE.test(value ?? "");
    if (effect !== "value") continue;
    state["names-container"] ||= option === "--cidfile";
    return isLast && value === undefined ? "takes-next" : "whole";
  }
  return "whole";
}

/** The options of one word, and the value after its `=`. */
function splitOption(word: string): {
  options: string[];
  value: string | undefined;
} {
  const equals = word.indexOf("=");
  const name = equals < 0 ? word : word.slice(0, equals);
  return {
    options: name.startsWith("--")
      ? [name]
      : [...(name.slice(1) || "-")].map((letter) => `-${letter}`),
    value: equals < 0 ? undefined : word.slice(equals + 1),
  };
}
