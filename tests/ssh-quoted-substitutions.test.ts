import { describe, expect, spyOn, test } from "bun:test";
import { quoteSubstitutions } from "../src/modules/analysis/ssh/quoted-substitutions.ts";

describe("quoteSubstitutions", () => {
  test.each([
    ["echo $(date) x", 'echo "$(date)" x'],
    ["a $(b $(c)) d", 'a "$(b $(c))" d'],
    ["a $(b)/c$(d)", 'a "$(b)"/c"$(d)"'],
    ["a $(( 1 + 2 ))", 'a "$(( 1 + 2 ))"'],
    ["a $(b; c) # it's $(d)\n$(e)", 'a "$(b; c)" # it\'s $(d)\n"$(e)"'],
    ["a#b$(c)", 'a#b"$(c)"'],
  ])("%p becomes %p", (command, quoted) => {
    expect(quoteSubstitutions(command)).toBe(quoted);
  });

  test.each([
    'echo "$(date)"',
    'echo "a $(b "c") d"',
    "echo '$(date)'",
    "echo $'it\\'s $(date)'",
    "echo \\$(date)",
    "echo `a $(b)`",
    "echo $(date",
    "echo `a $(b) c",
    'echo "`a" $(b)',
    "echo `a\\` $(b)\\",
    "echo $a (b)",
  ])("%p stays as it is", (command) => {
    expect(quoteSubstitutions(command)).toBe(command);
  });

  // Each table is one `fill`, and takes time in proportion to the whole text.
  test("the pairs of a command are worked out once", () => {
    const tables = (count: number): number => {
      const fill = spyOn(Int32Array.prototype, "fill");
      quoteSubstitutions("$( ((1)) ) ".repeat(count));
      const { length } = fill.mock.calls;
      fill.mockRestore();
      return length;
    };
    expect([tables(1), tables(50)]).toEqual([1, 1]);
  });
});
