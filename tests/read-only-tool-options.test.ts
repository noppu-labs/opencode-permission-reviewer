import { describe, expect, test } from "bun:test";
import { readOnlyCommand } from "../src/modules/analysis/reads/read-only-command.ts";

const reads = (command: string): boolean =>
  readOnlyCommand(command) !== undefined;
const lines = (text: string): string[] =>
  text
    .trim()
    .split("\n")
    .map((line) => line.trim());

describe("an awk program that can write or run something gives no answer", () => {
  test.each([
    `awk 'BEGIN{print 1system("a")}'`,
    `awk 'BEGIN{print .5system("a")}'`,
    `awk '{print $1system("a")}' f`,
    `awk 'BEGIN{x = system ("a")}'`,
    `gawk 'BEGIN{awk::system("a")}'`,
    `awk 'BEGIN{awk::system("a")}'`,
    `awk 'BEGIN{sys\\\ntem("a")}'`,
    `awk 'BEGIN{"a" | getline}'`,
    `awk 'BEGIN{1getline x < "a"}'`,
    `awk 'BEGIN{print "a" |& "b"}'`,
    `awk 'BEGIN{printf "a" > "b"}'`,
    `awk 'BEGIN{printf("a") >> "b"}'`,
    `awk 'BEGIN{print "a"||"b" | "c"}'`,
    `awk 'BEGIN{f = "system"; @f("a")}'`,
    `awk '@load "a"; {print}'`,
    `awk '@include "a"; {print}'`,
    `awk 'BEGIN{extension("a", "b")}'`,
    `awk 'BEGIN{1extension("a", "b")}'`,
    `awk 'BEGIN{SYMTAB["x"] = 1}'`,
    `awk 'BEGIN{PROCINFO["a", "pty"] = 1}'`,
    // Options before and after the program.
    "awk -F: -f prog f",
    "awk -v x=1 -f prog f",
    "awk -vx=1 -E prog f",
    "awk -F: -i inplace '{print}' f",
    "awk -v x=1 -l lib '{print}' f",
    "awk -o out '{print}' f",
    "awk -dout '{print}' f",
    "awk -p '{print}' f",
    "awk -D '{print}' f",
    "awk --file=prog f",
    "awk --source '{print}' f",
    "awk '{print}' -f prog",
    "awk '{print}' f -e 'BEGIN{x=1}'",
    `awk '{print}' "$f"`,
    "awk '{print}' $f",
    "awk '{print}' $HOME/$f",
    `awk -v "x=$y" '{print}' f`,
  ])("%s", (command) => expect(reads(command)).toBe(false));

  test.each([
    "awk '{print $1}' f",
    "awk -F: '{print $1}' /etc/passwd",
    "awk -F '\\t' -v n=3 'NR==n || /a/ {printf \"%s\\n\", $2}' f",
    "awk '{s += $1} END {print s}' x=1 f -",
    "awk '{print $1}' $HOME/a /b",
    `for f in a b; do awk 'NR<5' "$f"; done`,
  ])("the usual form %s counts", (command) =>
    expect(reads(command)).toBe(true),
  );
});

// The last three move to another repository, which has settings of its own.
describe("a git option that is not in the list gives no answer", () => {
  test.each(
    lines(`
    git grep -5Oa x
    git grep -n5Oa x
    git grep -Oa x
    git grep -nO x
    git grep --open-files-in-pager=a x
    git grep --op=a x
    git grep --textconv x
    git grep -f patterns
    git cat-file --t HEAD:f
    git cat-file --te HEAD:f
    git cat-file --textconv HEAD:f
    git cat-file --filters HEAD:f
    git cat-file --fi HEAD:f
    git log --output=a
    git log --o=a
    git log -p --ext-diff
    git log --ext
    git log --show-signature
    git log -1 --format=%G?
    git log --pretty='%h %GS'
    git show --format=%+G?
    git rev-list --format='% GK' HEAD
    git shortlog --group=format:%GS
    git for-each-ref --format='%(signature)'
    git for-each-ref --format '%(*signature:grade)'
    git for-each-ref --sort=-signature
    git for-each-ref --sort=v:signature
    git for-each-ref --sort=-version:signature:key
    f='%(signature)'; git for-each-ref --format "$f"
    git branch --format='%(signature:key)'
    git log --nosuch
    git log --sta
    git log -Oa
    git show --output a
    git diff --output a
    git diff -pOa
    git diff --textconv
    git diff --text
    git diff --submodule=diff
    git shortlog --output=a
    git rev-list --output=a HEAD
    git blame --contents a f
    git blame -S a f
    git status --nosuch
    git ls-files --recurse-submodules
    git for-each-ref --nosuch
    git rev-parse --parseopt
    git branch --edit-description
    git branch -D a
    git branch --list -D a
    git worktree
    git remote add a b
    git --paginate log
    git --exec-path=. log
    cd a && git merge-base a b
    cd a && git rev-parse 'HEAD^{tree}'
    cd a && git log
    `),
  )("%s", (command) => expect(reads(command)).toBe(false));

  test.each(
    lines(`
    git log
    git log --oneline -20
    git log -n 5 --stat --format='%h %s' main..HEAD -- src
    git log -1 --format=%cr main
    git log --grep=x --author a --since '2 weeks ago'
    git log -S'.config/opencode' --oneline
    git log -p -L 10,20:a.ts
    git log --graph --all --decorate --pretty=format:%h
    git log --follow --name-status -- a
    git diff HEAD~1 -- src/index.ts
    git diff --stat --cached
    git diff -U5 -w --no-color --word-diff
    git diff --name-only origin/main...HEAD
    git diff --name-only --diff-filter=ACM
    git show HEAD:package.json
    git show --stat -s HEAD
    git --no-pager show --no-patch --format=%B HEAD
    git status --short --branch
    git status -sb
    git status --porcelain=v2 -uno
    git blame -L 10,20 src/index.ts
    git blame -w -C -L10,+5 a
    git grep -n X -- docs
    git grep -nE 'a|b' HEAD
    git grep -rin -A3 x
    git grep -l -e a --and -e b
    git ls-files -z '*.md'
    git ls-files --others --exclude-standard
    git ls-tree -r --name-only HEAD
    git rev-parse --abbrev-ref HEAD
    git rev-parse --short HEAD
    git rev-list --count main..HEAD
    git merge-base origin/main HEAD
    git for-each-ref --format='%(refname:short)' --sort=-committerdate refs/heads
    git shortlog -sn --no-merges
    git cat-file -p HEAD:a
    git branch -a
    git branch --format='%(refname:short)'
    git remote -v
    git stash list
    git worktree list --porcelain
    cd a && git rev-parse --show-toplevel
    cd a && git rev-parse --abbrev-ref HEAD
    `),
  )("the usual form %s counts", (command) => expect(reads(command)).toBe(true));
});
