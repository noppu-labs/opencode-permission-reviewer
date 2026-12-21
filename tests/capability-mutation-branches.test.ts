import { describe, expect, test } from "bun:test";
import { classifyPath } from "../src/modules/analysis/capability/bash-mutation.ts";
import {
  gitSubcommandMutates,
  gitSubcommandOf,
} from "../src/modules/analysis/capability/git-subcommand-forms.ts";
import { mutationOperands } from "../src/modules/analysis/capability/mutation-operands.ts";
import { readOnlyToolMutation } from "../src/modules/analysis/capability/read-only-tool-mutations.ts";
import type { ShellToken } from "../src/modules/analysis/shell/shell-token.ts";

// Characterisation of the capability mutation-helper branches. Each row asserts
// the current output.

function words(command: string): ShellToken[] {
  return command.split(" ").map((value) => ({ value, raw: value }));
}

function operands(command: string): ReturnType<typeof mutationOperands> {
  const cmd = words(command);
  return mutationOperands(cmd[0]?.value ?? "", cmd);
}

describe("mutationOperands", () => {
  test.each([
    ["ln a b", ["a"], ["b"], true],
    ["rename", [], [], false],
    ["rename -v", [], [], false],
    ["cp -t", [], [], false],
    ["cp --target-directory", [], [], false],
    ["cp -S", [], [], false],
    ["rsync -ve", [], [], false],
    // rsync has no --target-directory option, so the long form is skipped.
    ["rsync --target-directory=x a b", ["a"], ["b"], true],
    ["rsync -e ssh a host:b", ["a"], ["host:b"], true],
    ["mv -fS .bak a b", ["a"], ["b"], true],
    ["cp a", [], ["a"], true],
    // A second `--` is an operand.
    ["cp -- -- x", ["--"], ["x"], true],
  ])("%s", (command, sources, destinations, sawOperand) => {
    expect(operands(command)).toEqual({ sources, destinations, sawOperand });
  });

  // `-t DIR` with no source: the directory is the destination, yet no
  // operand was seen. The result says the destination is a directory.
  test("cp -t dir", () => {
    expect(operands("cp -t dir")).toEqual({
      sources: [],
      destinations: ["dir"],
      sawOperand: false,
      targetDirectory: true,
    });
  });
});

describe("readOnlyToolMutation", () => {
  const deletes = (
    writeTargets: string[],
  ): ReturnType<typeof readOnlyToolMutation> => ({
    writeTargets,
    deletion: true,
  });
  const executes = { writeTargets: [], executesCode: true };
  test.each([
    ["find -- / -delete", deletes(["/"])],
    ["find -D tree / -delete", deletes(["/"])],
    ["find -D", undefined],
    ["find -H -L -P -O3 / -delete", deletes(["/"])],
    ["find", undefined],
    // A bare `-O` ends the option scan, so `/` is not taken as a root.
    ["find -O / -delete", deletes([])],
    ["find / ! -name x -delete", deletes(["/"])],
    ["find ( -name x ) -delete", deletes([])],
    ["find -delete", deletes([])],
    ["find . -fls out", { writeTargets: ["out"] }],
    ["find . -fprint out", { writeTargets: ["out"] }],
    ["find . -fprint0 out", { writeTargets: ["out"] }],
    ["find . -fls", undefined],
    ["find . -fls -x", undefined],
    ["find . -ok rm {} ;", executes],
    ["find . -okdir rm {} ;", executes],
    ["find . -execdir rm {} ;", executes],
    ["find . -name x", undefined],
    ["sort --output out", { writeTargets: ["out"] }],
    ["sort --output=out", { writeTargets: ["out"] }],
    ["sort -o", undefined],
    // getopt takes the next word as the value even when it looks like an option.
    ["sort -o -x", { writeTargets: ["-x"] }],
    ["sort -oout", { writeTargets: ["out"] }],
    ["sort -uo out", { writeTargets: ["out"] }],
    ["sort -nruoout", { writeTargets: ["out"] }],
    ["sort --out=out", { writeTargets: ["out"] }],
    ["sort --o out", { writeTargets: ["out"] }],
    // --c is ambiguous (--check, --compress-program), so it matches neither.
    ["sort --c out", undefined],
    ["sort --co gzip a", executes],
    ["sort --compress-program=gzip a", executes],
    // -t and -k consume their value, so the `o` after them is not -o.
    ["sort -t o a", undefined],
    ["sort -to a", undefined],
    ["sort -k2o a", undefined],
    ["sort -- -o out", undefined],
    ["sort a", undefined],
    ["uniq a b", { writeTargets: ["b"] }],
    ["uniq a -", undefined],
    ["uniq - b", { writeTargets: ["b"] }],
    ["uniq -f 1 a", undefined],
    ["uniq -cf 1 a b", { writeTargets: ["b"] }],
    ["uniq -f1 a b", { writeTargets: ["b"] }],
    ["uniq --skip-f 2 a", undefined],
    ["uniq --skip-fields=2 a b", { writeTargets: ["b"] }],
    ["uniq --ch 3 a", undefined],
    // getopt_long permutes: options may follow the operands.
    ["uniq a -w 3 b", { writeTargets: ["b"] }],
    ["uniq -- -c b", { writeTargets: ["b"] }],
    ["xxd a b", { writeTargets: ["b"] }],
    ["xxd -c 8 a", undefined],
    ["xxd -c8 a b", { writeTargets: ["b"] }],
    ["xxd -cols 8 a b", { writeTargets: ["b"] }],
    ["xxd --cols 8 a", undefined],
    // -capitalize is a flag, not -c with a value.
    ["xxd -capitalize a b", { writeTargets: ["b"] }],
    ["xxd -seek 4 a", undefined],
    ["xxd -R always a", undefined],
    ["xxd -Ralways a b", { writeTargets: ["b"] }],
    // xxd stops reading options at its first operand.
    ["xxd a -x", { writeTargets: ["-x"] }],
    ["xxd -r a b", { writeTargets: ["b"] }],
    ["tree -o out", { writeTargets: ["out"] }],
    ["tree -ao out", { writeTargets: ["out"] }],
    ["tree -Lo 2 out", { writeTargets: ["out"] }],
    ["tree -L2 -o out", { writeTargets: ["out"] }],
    ["tree -L2o out", { writeTargets: ["out"] }],
    ["tree -L 2 src", undefined],
    ["tree --sort name src", undefined],
    ["tree --charset=utf8 -o out", { writeTargets: ["out"] }],
    ["tree -R -L 1 -H . docs", { writeTargets: ["docs"] }],
    ["tree -R", { writeTargets: ["."] }],
    ["tree -- -o", undefined],
    ["yq e . f", undefined],
    ["yq -i . f.yaml", { writeTargets: [".", "f.yaml"] }],
    ["yq --inplace", { writeTargets: ["."] }],
    ["yq -i", { writeTargets: ["."] }],
    ["yq -iP . f.yaml", { writeTargets: [".", "f.yaml"] }],
    ["yq --inplace=true . f.yaml", { writeTargets: [".", "f.yaml"] }],
    ["yq --inplace=false . f.yaml", undefined],
    ["yq -i=false . f.yaml", undefined],
    ["yq -oi . f.yaml", undefined],
    ["yq -s $index . f.yaml", { writeTargets: ["."] }],
    ["yq -Ms $index . f.yaml", { writeTargets: ["."] }],
    ["yq --split-exp=$index . f.yaml", { writeTargets: ["."] }],
    [
      "yq --split-exp-file e --security-allow-write-any-path . f.yaml",
      { writeTargets: ["/"] },
    ],
    ["yq -- -i", undefined],
  ])("%s", (command, expected) => {
    const cmd = words(command);
    expect(readOnlyToolMutation(cmd, cmd[0]?.value ?? "")).toEqual(expected);
  });
});

describe("classifyPath", () => {
  const none = { temporary: false, workspace: false, external: false };
  test.each([
    ["", "/w", "/w", none],
    ["&1", "/w", "/w", none],
    ["~", "/w", "/w", { temporary: false, workspace: false, external: true }],
    [
      "C:/x",
      "/w",
      "/w",
      { temporary: false, workspace: false, external: true },
    ],
    [
      "C:/../x",
      "/w",
      "/w",
      { temporary: false, workspace: false, external: true },
    ],
    [
      "C:/a/../../x",
      "/w",
      "/w",
      { temporary: false, workspace: false, external: true },
    ],
    [
      "/w/other",
      "/w/sub",
      "/w",
      { temporary: false, workspace: true, external: false },
    ],
    [
      "x",
      "/tmp/w",
      "/tmp/w",
      { temporary: true, workspace: true, external: false },
    ],
  ])("case %#", (target, directory, worktree, expected) => {
    expect(classifyPath(target, directory, worktree)).toEqual(expected);
  });
});

describe("gitSubcommandOf", () => {
  test.each([
    ["git --no-pager push", { sub: "push", index: 2 }],
    ["git -C dir -c k=v status", { sub: "status", index: 5 }],
    // A lone `-` is not an option, so it is taken as the subcommand.
    ["git - push", { sub: "-", index: 1 }],
    ["git -C", {}],
    ["git --bare", {}],
    ["git", {}],
  ])("%s", (command, expected) => {
    expect(gitSubcommandOf(words(command))).toEqual(expected);
  });
});

describe("gitSubcommandMutates", () => {
  test.each([
    ["git symbolic-ref --delete HEAD", true],
    ["git symbolic-ref HEAD refs/heads/x", true],
    ["git symbolic-ref HEAD", false],
    ["git worktree", false],
    ["git worktree list", false],
    ["git worktree add x", true],
    ["git notes", false],
    ["git notes list", false],
    ["git notes show", false],
    ["git notes add -m x", true],
    ["git submodule", false],
    ["git submodule status", false],
    ["git submodule summary", false],
    ["git submodule update", true],
    ["git config user.name x", true],
    ["git config --unset user.name", true],
    ["git config user.name", false],
    // The verb pattern matches inside a key name: `preset` contains `set`.
    ["git config core.preset", true],
    ["git remote show origin", false],
    ["git remote get-url origin", false],
    ["git tag", false],
    ["git branch -a", false],
    ["git commit", true],
    ["git status", false],
  ])("%s", (command, expected) => {
    const cmd = words(command);
    expect(gitSubcommandMutates(cmd, cmd[1]?.value ?? "", 1)).toBe(expected);
  });

  test("reads the arguments after the given subcommand index", () => {
    const cmd = words("git -C dir branch -a");
    expect(gitSubcommandMutates(cmd, "branch", 3)).toBe(false);
  });
});
