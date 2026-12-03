// How a curl or wget command's words read against its option table: the options it gives, with their values, and its operands.

import type { ShellToken } from "../shell/shell-token.ts";
import type { TransferOption } from "./brake-transfer-options.ts";

/** An option as given: its value (empty for a flag) and the index in the
 *  command of the word that carries the value, or the flag itself. */
interface ParsedOption {
  option: TransferOption;
  value: string;
  word: number;
}

export interface ParsedTransfer {
  options: ParsedOption[];
  operands: string[];
}

function longOption(
  table: readonly TransferOption[],
  name: string,
): TransferOption | undefined {
  return table.find((option) => option.long.includes(name));
}

function shortOption(
  table: readonly TransferOption[],
  letters: string,
): TransferOption | undefined {
  return table.find((option) => option.short === letters);
}

/** The command's words read against `table`, or `undefined` when a word is
 *  an unknown option or an option lacks its value. */
export function parseTransfer(
  command: readonly ShellToken[],
  table: readonly TransferOption[],
): ParsedTransfer | undefined {
  const parsed: ParsedTransfer = { options: [], operands: [] };
  let endOfOptions = false;
  for (let index = 1; index < command.length; index += 1) {
    const word = command[index]?.value ?? "";
    if (endOfOptions || word === "-" || !word.startsWith("-")) {
      parsed.operands.push(word);
      continue;
    }
    if (word === "--") {
      endOfOptions = true;
      continue;
    }
    const next = word.startsWith("--")
      ? readLong(command, index, table, parsed)
      : readShort(command, index, table, parsed);
    if (next === undefined) return undefined;
    index = next;
  }
  return parsed;
}

/** Reads the long option at `index`; returns the index of the last word it
 *  used, or `undefined` when it is unknown or lacks its value. */
function readLong(
  command: readonly ShellToken[],
  index: number,
  table: readonly TransferOption[],
  parsed: ParsedTransfer,
): number | undefined {
  const word = command[index]?.value ?? "";
  const equals = word.indexOf("=");
  const name = word.slice(2, equals === -1 ? undefined : equals);
  const option = longOption(table, name);
  if (option === undefined) return undefined;
  if (equals !== -1) {
    if (!option.value) return undefined;
    return keepOption(parsed, option, word.slice(equals + 1), index);
  }
  if (!option.value) return keepOption(parsed, option, "", index);
  return keepNextWord(command, index, option, parsed);
}

/** Reads the short option or cluster at `index`, like `readLong`. */
function readShort(
  command: readonly ShellToken[],
  index: number,
  table: readonly TransferOption[],
  parsed: ParsedTransfer,
): number | undefined {
  const word = command[index]?.value ?? "";
  const whole = shortOption(table, word.slice(1));
  if (whole !== undefined && !whole.value && word.length > 2)
    return keepOption(parsed, whole, "", index);
  for (let letter = 1; letter < word.length; letter += 1) {
    const option = shortOption(table, word[letter] ?? "");
    if (option === undefined) return undefined;
    if (!option.value) {
      keepOption(parsed, option, "", index);
      continue;
    }
    const glued = word.slice(letter + 1);
    return glued === ""
      ? keepNextWord(command, index, option, parsed)
      : keepOption(parsed, option, glued, index);
  }
  return index;
}

/** Keeps the word after `index` as `option`'s value, if there is one. */
function keepNextWord(
  command: readonly ShellToken[],
  index: number,
  option: TransferOption,
  parsed: ParsedTransfer,
): number | undefined {
  const value = command[index + 1];
  return value === undefined
    ? undefined
    : keepOption(parsed, option, value.value, index + 1);
}

function keepOption(
  parsed: ParsedTransfer,
  option: TransferOption,
  value: string,
  word: number,
): number {
  parsed.options.push({ option, value, word });
  if (option.long.includes("url")) parsed.operands.push(value);
  return word;
}
