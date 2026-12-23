import { describe, expect, test } from "bun:test";
import { readOnlyCommand } from "../src/modules/analysis/reads/read-only-command.ts";

const reads = (command: string): boolean =>
  readOnlyCommand(command) !== undefined;
const lines = (text: string): string[] =>
  text
    .trim()
    .replaceAll("$BRACE", "$")
    .split("\n")
    .map((line) => line.trim());

// A variable can be empty where the command uses it: set later, in a subshell,
// in a branch that does not run, or only for the command itself.
describe("what follows a variable may be an option when it is empty", () => {
  test.each(
    lines(String.raw`
    f=a git diff "$f--output=x"
    git diff "$f--output=x"; f=a
    false && f=a; git diff "$f--output=x"
    (f=a); git log "$f--output=x"
    f=a; git log "$f--output=x"
    f=a sort "$f-o" y x
    f=a sort "$f"-o y x
    f=a sort "$f"'-o' y x
    f=a sort "$f"\-o y x
    f=a sort "$f""-o" y x
    f=a sort "$f"''-o y x
    f=a sort "$BRACE{f}-o" y x
    f=a sort "$f$BRACE{f}-o" y x
    f=a find a "$f-delete"
    f=a rg "$f--pre=b" x a
    f=a sed s/a/b/ "$f-i" a
    f=a awk '{print}' "$f-f" a
    f=a; g=-o; sort "$f$g" x
    f=a; g=-o; sort "$f"$g x
    f=a; g=-o; sort "$f"$BRACE{g} x
    f=a; sort "$f$(ls)" x
    f=a; sort "$f"$(ls) x
    f=a; sort "$f$1" x
    f=a; sort "$f"{-o,b} x
    f=a; sort "$f"* x
    f=a; g="$f-o"; sort "$g" x
    x="$f-o"; f=a; sort "$x" a b
    f=a; g=-o; h="$f$g"; sort "$h" x
    f=a; g="$f"; h="$g-o"; sort "$h" x
    for f in a b; do sort "$f-o" x; done
    sort "$HOME-o" x
    sort "$PWD-o" x
    sort "$HOME$f" x
    f=; sort "$f" x
    f=a; sort $f x
    f=a; sed $f -i x
    f=a; awk $f '{print}' x
    f=a; sort "$BRACE{f:-x}" x
    f=a; f+=-o; sort "$f" x
    HOME= sort "$HOME/a"
    unset HOME; sort "$HOME/a"
    `),
  )("%s", (command) => expect(reads(command)).toBe(false));
});

describe("the everyday forms count", () => {
  test.each(
    lines(String.raw`
    f=a; sort "$f"
    f=a; sort "$f/x" "$f.json" "$f x"
    f=a; sort "$BRACE{f}/x" "$BRACE{f}.json" "$BRACE{f}_x"
    f=a; sort "$f"/x "$f".json "$f"
    f=a; g=b; sort "$f/$g" "$f.$g-o"
    f=a; g="$f/b"; sort "$g" "$g/c"
    f=a; f+=b; sort "$f"
    for f in src/*.ts; do sed -n 5p "$f"; done
    for f in a b; do [ -f "$f" ] && sed -n 1,9p "$f"; done
    for d in packages/*/; do sort "$d/package.json"; done
    for d in a b; do find "$d"/src -name x; done
    sort "$HOME/a" "$PWD/b" "$HOME"
    v=main; git log --oneline "$v..HEAD"
    v=main; git show "$BRACE{v}:package.json"
    f=a; sort -k "$f" b
    `),
  )("%s", (command) => expect(reads(command)).toBe(true));
});
