// What the text of a command shows about the variables it sets.

import { type ReadWord, readWord } from "./word-reading.ts";

/** Variables that hold a full path in every session. */
const HOLDS_A_PATH = new Set(["HOME", "PWD"]);
const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=/;
const MAX_DEPTH = 5;

export interface Assignment {
  name: string;
  value: ReadWord;
}

export function assignmentIn(raw: string): Assignment | undefined {
  const found = ASSIGNMENT.exec(raw);
  if (found?.[1] === undefined) return undefined;
  const rest = raw.slice(found[0].length);
  const value = readWord({ raw: rest, value: rest });
  return value === undefined ? undefined : { name: found[1], value };
}

/** Each variable the command sets, with every value it may get; undefined
 *  stands for one the text does not show. */
export class Variables {
  readonly #values = new Map<string, (ReadWord | undefined)[]>();

  add(name: string, value: ReadWord | undefined): void {
    const values = this.#values.get(name);
    if (values === undefined) this.#values.set(name, [value]);
    else values.push(value);
  }

  /** Whether the command gets `word` as one word, or as several words, that
   *  cannot start with `-`. */
  isOperand(word: ReadWord, depth = 0): boolean {
    if (word.splits || depth > MAX_DEPTH) return false;
    if (word.lead !== undefined) return word.lead !== "-";
    if (word.literal || word.variable === undefined) return false;
    const values = this.#values.get(word.variable);
    if (values === undefined) return HOLDS_A_PATH.has(word.variable);
    return values.every(
      (value) => value !== undefined && this.isOperand(value, depth + 1),
    );
  }
}
