// How python, perl and ruby read an option word: short options letter by letter, long ones by a list.

import type {
  InterpreterSpec,
  ShortOptionGrammar,
} from "./interpreter-specs.ts";

export interface OptionReading {
  /** The script operand cannot follow: inline code or a module. */
  ends: boolean;
  /** How many of the following words are the option's value. */
  skip: number;
  /** The letter that decides, and what stands after it in the same word. */
  letter?: string;
  value?: string;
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
