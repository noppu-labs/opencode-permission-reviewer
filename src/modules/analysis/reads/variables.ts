// What the text of a command shows about the variables it sets.

import { type ReadWord, readWord } from "./word-reading.ts";

/** Variables that hold a full path in every session. */
const HOLDS_A_PATH = new Set(["HOME", "PWD"]);
const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=/;
/** Variables one after another that are followed to a value. */
const MAX_STEPS = 5;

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
  /** Per variable, what `#stepsTo` found, so that each is followed once. */
  readonly #steps = new Map<string, number>();

  add(name: string, value: ReadWord | undefined): void {
    this.#steps.clear();
    const values = this.#values.get(name);
    if (values === undefined) this.#values.set(name, [value]);
    else values.push(value);
  }

  /** Whether the command gets `word` as one word, or as several words, that
   *  cannot start with `-`, also when a variable at its start is empty. */
  isOperand(word: ReadWord): boolean {
    return this.#stepsOf(word) <= MAX_STEPS;
  }

  /** How many variables lie between `word` and its first character: infinite
   *  when that is a `-` or the text does not show it. */
  #stepsOf({ splits, lead, literal, variable }: ReadWord): number {
    if (splits) return Number.POSITIVE_INFINITY;
    if (lead !== undefined) return lead === "-" ? Number.POSITIVE_INFINITY : 0;
    if (literal || variable === undefined) return Number.POSITIVE_INFINITY;
    return 1 + this.#stepsTo(variable);
  }

  /** The most steps that a value of the variable `name` takes. */
  #stepsTo(name: string): number {
    const known = this.#steps.get(name);
    if (known !== undefined) return known;
    const values = this.#values.get(name);
    if (values === undefined)
      return HOLDS_A_PATH.has(name) ? 0 : Number.POSITIVE_INFINITY;
    // Stands while the values are followed, so a circle of variables ends.
    this.#steps.set(name, Number.POSITIVE_INFINITY);
    let most = 0;
    for (const value of values)
      most = Math.max(
        most,
        value === undefined ? Number.POSITIVE_INFINITY : this.#stepsOf(value),
      );
    this.#steps.set(name, most);
    return most;
  }
}
