// Whether a find over the filesystem root only deletes files of a narrow name: the one shape of it the user may be asked about. Everything this cannot read for certain counts as not narrow.

import type { ShellToken } from "../shell/shell-token.ts";
import type { AnalyzedSegment } from "./brake-analyzed-segments.ts";
import type { FindCommand } from "./brake-find-root.ts";

const PLAIN_TESTS = new Set(["-xdev", "-mount", "-depth", "-print"]);
const VALUE_TESTS = new Set([
  "-type",
  "-size",
  "-mtime",
  "-mmin",
  "-atime",
  "-ctime",
  "-user",
  "-maxdepth",
  "-mindepth",
]);
const NAME_TESTS = new Set(["-name", "-iname"]);

const REMOVERS = new Set(["rm", "/bin/rm", "/usr/bin/rm"]);
/** The options of rm that may stand in an exec action, and `--`. */
const RM_OPTION =
  /^(?:-[A-Za-z]+|--|--recursive|--force|--verbose|--one-file-system)$/;

/** Unquoted text that no shell replaces or splits. */
const PLAIN_TEXT = /^[\w./:=@%+,-]*$/;
/** An absolute path, whose live `*` still gives only absolute paths. */
const ABSOLUTE_PATH = /^\/[\w./*-]*$/;
/** What can hold a command of its own, whose output or words join others. */
const SUBSTITUTION = /[(`]/;

/** Whether `find`, a command of `segment`, reads as deleting files of a narrow
 *  name only, and its words are all there is to it: no substitution, xargs or
 *  other find's exec action takes part. */
export function deletesNamedFilesOnly(
  { words, expression, nested }: FindCommand,
  { segment, heads }: AnalyzedSegment,
): boolean {
  if (nested || heads.some(({ head }) => head === "xargs")) return false;
  if (segment.endedBy === "(" || segment.precededBy === ")") return false;
  if (segment.tokens.some(({ value }) => SUBSTITUTION.test(value)))
    return false;
  return (
    // The options and paths. find versions differ on a lone `,`.
    words
      .slice(0, words.length - expression.length)
      .every(
        (word) =>
          word.value !== "," &&
          (isLiteral(word) || ABSOLUTE_PATH.test(word.value)),
      ) && deletesByName(expression)
  );
}

/** Whether the expression, read left to right as find does, is known tests,
 *  at least one of them a narrow name, and then one deleting action that ends
 *  it. The order matters: an action before the name deletes everything. */
function deletesByName(words: readonly ShellToken[]): boolean {
  if (!words.every(isLiteral)) return false;
  let named = false;
  let index = 0;
  while (index < words.length) {
    const word = words[index]?.value ?? "";
    if (word === "-delete") return named && index === words.length - 1;
    if (word === "-exec") return named && removesFound(words.slice(index + 1));
    const width = testWidth(word, words[index + 1]?.value ?? "");
    if (width === 0) return false;
    named ||= NAME_TESTS.has(word);
    index += width;
  }
  return false;
}

/** The words a known test takes, or 0 for any other word and for a name that
 *  is not narrow. */
function testWidth(word: string, value: string): number {
  if (PLAIN_TESTS.has(word)) return 1;
  if (VALUE_TESTS.has(word)) return 2;
  return NAME_TESTS.has(word) && isNarrowName(value) ? 2 : 0;
}

/** Only letters, digits, `_`, `.`, `-` and `*`, with two letters or digits in
 *  a row. */
function isNarrowName(pattern: string): boolean {
  return /^[\w.*-]+$/.test(pattern) && /[A-Za-z0-9]{2}/.test(pattern);
}

/** Whether the words after `-exec` are an `rm`, with or without sudo, of what
 *  find hands it and nothing else, up to a terminator that is the last word. */
function removesFound(words: readonly ShellToken[]): boolean {
  const values = words.map(({ value }) => value);
  const end = values.findIndex(
    (value, index) =>
      value === ";" || (value === "+" && values[index - 1] === "{}"),
  );
  if (end !== words.length - 1) return false;
  const [program, ...operands] = values.slice(
    values[0] === "sudo" ? 1 : 0,
    end,
  );
  return (
    REMOVERS.has(program ?? "") &&
    operands.includes("{}") &&
    operands.every((word) => word === "{}" || RM_OPTION.test(word))
  );
}

/** Whether find gets the word as it is written: no expansion, glob or brace
 *  the shell would act on. `{}` is find's own. */
function isLiteral({ value, spans }: ShellToken): boolean {
  return (
    !/[$`]/.test(value) &&
    (spans ?? [{ text: value, quoted: false }]).every(
      ({ text, quoted }) =>
        quoted || PLAIN_TEXT.test(text.replaceAll("{}", "")),
    )
  );
}
