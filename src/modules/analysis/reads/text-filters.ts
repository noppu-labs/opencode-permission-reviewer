// The programs of sed and awk, and the arguments of test and printf, that write nothing.

import { operandsOf } from "./tool-rules.ts";
import type { Variables } from "./variables.ts";
import type { ReadWord } from "./word-reading.ts";

const SED_FLAG = /^(?:-[nErsuz]+|--(?:quiet|silent|regexp-extended|separate))$/;
const SED_SCRIPT = /^(?:-[nErsuz]*e|--expression)$/;
/** Text up to a delimiter. A bracket expression that holds the delimiter or a
 *  backslash is left out, because GNU and BSD sed end it in other places. */
const upTo = (mark: string): string =>
  String.raw`(?:[^${mark}\\\n[]|\\[^\n]|\[\^?\]?[^\]${mark}\\\n]*\])*${mark}`;
const replacementUpTo = (mark: string): string =>
  String.raw`(?:[^${mark}\\\n]|\\[^\n])*${mark}`;
/** A line number, `$` or `/pattern/`. */
const SED_ADDRESS = new RegExp(String.raw`^(?:\d+|\$|/${upTo("/")}I?)`);
/** `s` with one of the usual delimiters. Its flags leave out `w` and `e`. */
const SED_REPLACE = new RegExp(
  `^s(?:${["/", String.raw`\|`, "#"]
    .map((mark) => mark + upTo(mark) + replacementUpTo(mark))
    .join("|")})[gpiI0-9]*`,
);
const SED_SIMPLE = /^[pdqDNGHxnhgP=]/;

/** What is left of `text` after its optional address and one command that
 *  prints, deletes or replaces in the output. */
function afterSedCommand(text: string): string | undefined {
  let rest = text;
  const first = SED_ADDRESS.exec(rest);
  if (first !== null) {
    rest = rest.slice(first[0].length);
    if (rest.startsWith(",")) {
      const second = SED_ADDRESS.exec(rest.slice(1));
      if (second === null) return undefined;
      rest = rest.slice(1 + second[0].length);
    }
  }
  rest = rest.replace(/^ *!? */, "");
  const command = SED_SIMPLE.exec(rest) ?? SED_REPLACE.exec(rest);
  return command === null ? undefined : rest.slice(command[0].length);
}

function printsOnly(script: string): boolean {
  let rest = script.trim();
  while (rest !== "") {
    const after = afterSedCommand(rest)?.trimStart();
    if (after === undefined) return false;
    if (after !== "" && !after.startsWith(";")) return false;
    rest = after.slice(1).trimStart();
  }
  return true;
}

/** Whether every script given to sed only prints: those of `-e`, or else the
 *  first operand. */
export function sedReads(
  args: readonly ReadWord[],
  variables: Variables,
): boolean {
  const isScript = (word: ReadWord | undefined): boolean =>
    word?.literal === true && SED_SCRIPT.test(word.text);
  const scripts = args.filter((_, index) => isScript(args[index - 1]));
  const others = args.filter(
    (word, index) => !isScript(word) && !isScript(args[index - 1]),
  );
  const operands = operandsOf(others, variables, { flags: SED_FLAG });
  if (operands === undefined) return false;
  const program = scripts.length > 0 ? scripts : operands.slice(0, 1);
  return (
    program.length > 0 &&
    program.every((word) => word.literal && printsOnly(word.text))
  );
}

/** awk writes with `>`, `|` and `system`, and gawk loads code with `@`. */
const AWK_OUTPUT = /[>|@]|\\\r?\n|\bsystem\b|\bgetline\b/;

/** The index of awk's program after its `-F` and `-v` options. */
function awkProgram(args: readonly ReadWord[]): number {
  let index = 0;
  for (;;) {
    const { literal = false, text = "" } = args[index] ?? {};
    if (!literal || !/^-[Fv]/.test(text)) return index;
    index += text.length === 2 ? 2 : 1;
  }
}

export function awkReads(args: readonly ReadWord[]): boolean {
  const at = awkProgram(args);
  const program = args[at];
  return (
    args.slice(0, at + 1).every(({ literal }) => literal) &&
    program !== undefined &&
    !program.text.startsWith("-") &&
    !AWK_OUTPUT.test(program.text.replaceAll("||", " "))
  );
}

const UNARY_TEST = /^-[abcdefghknprsuwxzLNOS]$/;
const TEXT_TEST = /^(?:=|==|!=|-nt|-ot|-ef)$/;
const NUMBER_TEST = /^-(?:eq|ne|lt|le|gt|ge)$/;

const isNumber = (word: ReadWord | undefined): boolean =>
  word?.literal === true && /^\d+$/.test(word.text);

/** `a OPERATOR b`. zsh evaluates the operands of a number test, so those must
 *  be plain numbers. */
function comparesOnly([first, operator, last]: readonly ReadWord[]): boolean {
  if (operator?.literal !== true) return false;
  if (TEXT_TEST.test(operator.text)) return true;
  return NUMBER_TEST.test(operator.text) && isNumber(first) && isNumber(last);
}

/** Reads the simple forms of `test`: one word, one test of a file or text, or
 *  one comparison, each also after `!`. */
export function testReads(args: readonly ReadWord[]): boolean {
  const words = args.filter(({ text }) => !/^\]\]?$/.test(text));
  const negated = words[0]?.literal === true && words[0].text === "!";
  const test = negated ? words.slice(1) : words;
  if (test.some(({ splits, many }) => splits || many)) return false;
  if (test.length < 2) return true;
  if (test.length > 2) return test.length === 3 && comparesOnly(test);
  return test[0]?.literal === true && UNARY_TEST.test(test[0].text);
}

/** `%d` evaluates its argument in zsh, `%n` and `-v` set a variable. */
export function printfReads([format]: readonly ReadWord[]): boolean {
  return (
    format?.literal === true &&
    !format.text.startsWith("-") &&
    !/%(?![-0-9.]*[sbcq%])/.test(format.text)
  );
}
