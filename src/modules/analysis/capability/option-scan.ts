// A getopt_long reading of a command's words: its operands, the options it names, and the values they take.

import { elementAt } from "../../../utils/element-at.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import { longOption } from "./getopt-long-option.ts";

/** A long option: the shortest prefix getopt accepts, `--` included, whether
 *  it takes a value (`optional` only an attached one), and the key it is
 *  recorded under. */
type LongOption = readonly [
  minimum: number,
  takes: "value" | "optional" | "none",
  key: string,
];

export interface OptionSpec {
  /** Short letters whose value is the rest of the word or the next word. */
  valued: string;
  /** Short letters whose value is only the rest of the word. */
  optional?: string;
  long?: Readonly<Record<string, LongOption>>;
}

export interface ScannedOptions {
  operands: string[];
  /** The words after the first operand, which a getopt that stops there
   *  (BSD, or GNU under POSIXLY_CORRECT) reads as operands too. */
  trailing: string[];
  /** The short letters and long-option keys named. */
  seen: Set<string>;
  /** Each value taken, with its key, in order. */
  values: [key: string, value: string][];
}

/** Options and operands mix, and `--` ends the options. An option the spec
 *  does not list takes no value, so the word after it stays an operand. */
export function scanOptions(
  words: readonly string[],
  spec: OptionSpec,
): ScannedOptions {
  const scanned: ScannedOptions = {
    operands: [],
    trailing: [],
    seen: new Set(),
    values: [],
  };
  for (let index = 0; index < words.length; index += 1) {
    const word = elementAt(words, index, "words");
    if (word === "--") {
      scanned.operands.push(...words.slice(index + 1));
      break;
    }
    if (!word.startsWith("-") || word === "-") {
      if (scanned.operands.length === 0)
        scanned.trailing = words.slice(index + 1);
      scanned.operands.push(word);
    } else if (word.startsWith("--"))
      index += scanLong(word, words[index + 1], spec, scanned);
    else index += scanShort(word, words[index + 1], spec, scanned);
  }
  return scanned;
}

/** Record a long option; returns how many following words its value takes. */
function scanLong(
  word: string,
  next: string | undefined,
  spec: OptionSpec,
  scanned: ScannedOptions,
): number {
  const found = matchLong(word, spec);
  if (found === undefined) {
    scanned.seen.add(word);
    return 0;
  }
  const { takes, key, inline } = found;
  scanned.seen.add(key);
  const value = inline ?? (takes === "value" ? next : undefined);
  if (value !== undefined && takes !== "none")
    scanned.values.push([key, value]);
  return takes === "value" && inline === undefined ? 1 : 0;
}

function matchLong(
  word: string,
  spec: OptionSpec,
): { takes: LongOption[1]; key: string; inline?: string } | undefined {
  for (const [name, [minimum, takes, key]] of Object.entries(spec.long ?? {})) {
    const match = longOption(word, `--${name}`, minimum);
    if (match !== undefined) return { takes, key, ...match };
  }
  return undefined;
}

/** Record a short-option cluster; returns how many following words its
 *  value takes. */
function scanShort(
  word: string,
  next: string | undefined,
  spec: OptionSpec,
  scanned: ScannedOptions,
): number {
  for (let at = 1; at < word.length; at += 1) {
    const letter = word.charAt(at);
    scanned.seen.add(letter);
    const rest = word.slice(at + 1);
    if (spec.optional?.includes(letter) === true) {
      scanned.values.push([letter, rest]);
      return 0;
    }
    if (!spec.valued.includes(letter)) continue;
    const value = rest === "" ? next : rest;
    if (value !== undefined) scanned.values.push([letter, value]);
    return rest === "" && next !== undefined ? 1 : 0;
  }
  return 0;
}

/** The word the command receives, with each quoted character the shell
 *  would otherwise expand replaced by `_`: a quoted `~` or glob is part of a
 *  literal name, and so is a `$` or backtick unless double quotes, where
 *  they still expand, may hold it. */
export function literalWord({ raw, value, spans }: ShellToken): string {
  if (spans === undefined) return value;
  const literal = raw.includes('"') ? /[~*?[\]{}]/g : /[~$`*?[\]{}]/g;
  return spans
    .map(({ text, quoted }) => (quoted ? text.replace(literal, "_") : text))
    .join("");
}
