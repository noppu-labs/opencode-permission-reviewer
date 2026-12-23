import { expect, test } from "bun:test";
import { readOnlyCommand } from "../src/modules/analysis/reads/read-only-command.ts";

const reads = (command: string): boolean =>
  readOnlyCommand(command) !== undefined;

test.each([
  ['a=x; b="$a"; b="$a/y"; c="$b"; sort "$c" "$b" "$c"', true],
  ['a=x; a=-o; b="$a"; c="$b"; sort "$c"', false],
  // A circle of variables shows no value.
  ['a="$b"; b=x; b="$a"; sort "$a"', false],
  ['a="$b"; b=x; b="$a"; sort "$b"', false],
  ['a="$b"; b=x; b="$a"; c=x; sort "$c"', true],
  ['a=x; a="$a/y"; sort "$a"', false],
])("the values of a variable are followed: %s", (command, expected) =>
  expect(reads(command)).toBe(expected),
);

const names = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `v${index}`);

/** Assignments that give every name the next one, each `times` times. */
const chain = (of: readonly string[], times: number): string =>
  of
    .slice(1)
    .map((name, index) => `${of[index]}="$${name}";`.repeat(times))
    .join("");

const useAll = names(300)
  .map((name) => `sort "$${name}"`)
  .join(";");

test.each([
  ["many values", `${chain(["a", "b", "c", "d", "e"], 350)} e=x; sort "$a"`],
  ["a circle", `${chain(["a", "b", "c", "d", "a"], 350)} sort "$a"`],
  ["a long chain", `${chain(names(900), 1)} sort "$v0"`],
  ["a long circle", `${chain([...names(300), "v0"], 1)} ${useAll}`],
  ["many comment signs", `echo $(ls)${" #".repeat(20_000)}`],
])("%s take linear time", (_, command) => {
  const started = performance.now();
  readOnlyCommand(command);
  expect(performance.now() - started).toBeLessThan(250);
});
