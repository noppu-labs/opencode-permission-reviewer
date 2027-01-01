// How python, perl and ruby read an option word: short options letter by letter, long ones by a list.

import { UNRESOLVED_EXPANSION } from "../git/git-execution-directory.ts";
import type {
  InterpreterSpec,
  ShortOptionGrammar,
} from "./interpreter-specs.ts";

export interface OptionReading {
  /** The script operand cannot follow: inline code or a module. */
  ends: boolean;
  /** How many of the following words are the option's value. */
  skip: number;
  /** The letter that decides. */
  letter?: string;
  /** What stands after `letter` in the same word. Without it the value is the
   *  next word when `skip` is 1, and there is none when it is 0. */
  value?: string;
}

/** A file an interpreter runs, named from the folder the interpreter changes to. */
export interface ExecutedScript {
  path: string;
  /** The shell changes the name of the folder, so the file is not known. */
  unresolved: boolean;
}

function lettersReading(
  word: string,
  { ends, takesValue, takesRest }: ShortOptionGrammar,
): OptionReading {
  const letters = word.split("");
  const at = letters.findIndex(
    (letter, index) =>
      index > 0 && `${ends}${takesValue}${takesRest}`.includes(letter),
  );
  if (at < 0) return { ends: false, skip: 0 };
  const letter = word.charAt(at);
  const reading = { ends: ends.includes(letter), skip: 0, letter };
  const value = word.slice(at + 1);
  if (value !== "") return { ...reading, value };
  return { ...reading, skip: takesValue.includes(letter) ? 1 : 0 };
}

/** Undefined for a word that is no option, and for a spec without `shortOptions`. */
export function shortOptionReading(
  word: string,
  spec: InterpreterSpec | undefined,
): OptionReading | undefined {
  const short = spec?.shortOptions;
  if (short === undefined || !/^-[^-]|^--./.test(word)) return;
  if (!word.startsWith("--")) return lettersReading(word, short);
  return { ends: false, skip: spec?.longValueOptions?.has(word) ? 1 : 0 };
}

/** `path` as named from `folder`, joined as written. */
export function inFolder(folder: string, path: string): string {
  return folder === "" || path.startsWith("/") ? path : `${folder}/${path}`;
}

/** The script `path` of an interpreter that changes to `folder` first. */
export function scriptFrom(folder: string, path: string): ExecutedScript {
  const named = inFolder(folder, path);
  return {
    path: named,
    unresolved:
      named !== path &&
      (UNRESOLVED_EXPANSION.test(folder) || /\[|(?:^|\/)~/.test(folder)),
  };
}
