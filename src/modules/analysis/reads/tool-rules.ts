// How the arguments of a tool that can write are checked against the forms in which it only reads.

import type { Variables } from "./variables.ts";
import type { ReadWord } from "./word-reading.ts";

/** Tells whether a tool run with these arguments writes no file. */
export type ReadsOnly = (
  args: readonly ReadWord[],
  variables: Variables,
) => boolean;

export interface OptionRules {
  /** Options that stand alone, or carry their value in the same word. */
  flags: RegExp;
  /** Options whose value is the next word. */
  values?: RegExp;
  /** Most operands the tool may have before one of them names an output. */
  operands?: number;
}

const isOption = ({ literal, text }: ReadWord): boolean =>
  literal && text.startsWith("-") && text !== "-";

/** How many words the option at `index` takes, or 0 when it is not in the
 *  rules or its value may be an option or more than one word. */
function optionWidth(
  args: readonly ReadWord[],
  index: number,
  variables: Variables,
  { flags, values }: OptionRules,
): number {
  const { text } = args[index] as ReadWord;
  if (values?.test(text) !== true) return flags.test(text) ? 1 : 0;
  const value = args[index + 1];
  return value !== undefined && !value.many && variables.isOperand(value)
    ? 2
    : 0;
}

const operandWidth = (word: ReadWord, variables: Variables): number =>
  word.text === "-" || variables.isOperand(word) ? 1 : 0;

/** Splits arguments into operands, or gives undefined when an option is not
 *  in `rules` or a word could turn into one. */
function operandsOf(
  args: readonly ReadWord[],
  variables: Variables,
  rules: OptionRules,
): readonly ReadWord[] | undefined {
  const found: ReadWord[] = [];
  let index = 0;
  while (index < args.length) {
    const word = args[index] as ReadWord;
    // BSD tools take an option after an operand for another operand.
    const isLate = rules.operands !== undefined && found.length > 0;
    const width = isOption(word)
      ? optionWidth(args, index, variables, rules)
      : operandWidth(word, variables);
    if (width === 0 || (isLate && isOption(word))) return undefined;
    if (!isOption(word)) found.push(word);
    index += width;
  }
  return found;
}

/** A tool that only reads with these options. A glob may give any number of
 *  operands, so it does not count where the number matters. */
export function withOptions(rules: OptionRules): ReadsOnly {
  const { operands: most } = rules;
  return (args: readonly ReadWord[], variables: Variables): boolean => {
    const operands = operandsOf(args, variables, rules);
    if (operands === undefined) return false;
    if (most === undefined) return true;
    return operands.length <= most && operands.every(({ many }) => !many);
  };
}
