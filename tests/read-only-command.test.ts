import { describe, expect, test } from "bun:test";
import { readOnlyCommand } from "../src/modules/analysis/reads/read-only-command.ts";

const reads = (command: string): boolean =>
  readOnlyCommand(command) !== undefined;

describe("readOnlyCommand accepts", () => {
  test.each([
    "cat a/b",
    "ls -la ~/x | head -40",
    "/bin/ls a && /usr/bin/stat b",
    "cat a 2>/dev/null || true",
    "cat a >&2; cat b 2>&1; cat c &>/dev/null",
    "x=$(cat a/b); echo $x",
    'echo "n: $(ls a | head) `pwd`"',
    "[ -f a ] && echo yes || echo no",
    '[ "$x" = y ]; [ ! -d a ]; [ "$x" ]',
    "if [ -f a ]; then cat a; else echo none; fi",
    'for f in ~/a b; do [ -f "$f" ] && echo "= $f" && sed -n \'1,160p\' "$f"; done',
    'for f in a/*.md; do sed -n 5p "$f"; done',
    "x='a b'; sed -n 5p \"$x\"",
    'for d in a/*; do (cd "$d" && ls); done',
    'while read -r f; do cat "$f"; done < <(find a -name b)',
    'find a -type f | while read -r f; do head -3 "$f"; done',
    "find ~/a ~/b -maxdepth 4 -iname '*k*' 2>/dev/null | head -60",
    "find . \\( -name a -o -name b \\) -not -path './c/*' -print",
    "find a -name '*.md' -exec grep -l x {} +",
    "find a -name '*.md' -exec cat {} \\;",
    "find a -print0 | xargs -0 wc -l",
    "ls | xargs -I{} jq -r .name {}",
    "sed -n -e 1p -e '/a/,/b/p' f",
    "sed 's/a/b/g; s|c|d|' f",
    "sed -E 's/[0-9]+/n/' f",
    "awk '{print $1}' f",
    "awk -F: 'NR<20 || $2 == 1' f",
    "sort -u f | uniq -c | sort -rn -k 2",
    "rg -n 'a b' -g '*.ts' src",
    "fd -e ts . src",
    "tree -L 2 src",
    "git log --oneline -5 && git status --short",
    "git grep -n X -- docs",
    'cd "$(git rev-parse --show-toplevel)" && ls',
    "git branch --show-current",
    "opencode --version; node -v",
    "command -v opencode",
    "env | grep -i x",
    "printf '%s\\n' \"$x\"",
    "LC_ALL=C sort f",
    "time cat a",
    "set -euo pipefail; cat a",
  ])("%s", (command) => expect(reads(command)).toBe(true));
});

describe("readOnlyCommand gives no answer for", () => {
  test.each([
    // Programs and options that write.
    "rm a",
    "cat a | tee b",
    "sed -i s/a/b/ f",
    "sed -n 1p -i f",
    "sed -n --in-place 1p f",
    "sed -n 'w out' f",
    "sed 's/a/b/w out' f",
    "sed 's/a/b/e' f",
    "sed 's/a/b/;e id' f",
    "sed -n '1,5p;w out' f",
    "sed -f script f",
    // GNU and BSD sed end this address in different places.
    "sed '/[/p;s/]/w f/g' f",
    "sort -o out f",
    "sort --output=out f",
    "sort --compress-program=x f",
    "sort -T dir f",
    "uniq in out",
    "uniq a{b,c}",
    "find a -delete",
    "find a -exec rm {} \\;",
    "find a -exec cat {} \\; -delete",
    "find a -execdir cat {} \\;",
    "find a -ok cat {} \\;",
    "find a -fprint out",
    "find a -fprintf out %p",
    "find a -fls out",
    "ls | xargs rm",
    "ls | xargs sed -n 1p",
    "ls | xargs sh -c 'cat a'",
    "awk '{print > \"out\"}' f",
    "awk '{print | \"sh\"}' f",
    "awk 'BEGIN{system(\"id\")}'",
    "awk -f prog f",
    "awk -i inplace '{print}' f",
    "rg --pre x a",
    "fd a -x rm",
    "fd a -HX rm",
    "tree -o out",
    "file -C -m magic",
    "git -c core.pager=x log",
    "git -C other log",
    "git diff --output=out",
    "git diff --outp=out",
    "git grep -Ox a",
    "git grep -nOx a",
    "git branch new",
    "git stash",
    "git checkout a",
    "cd other && git status",
    "command rm a",
    "env X=1 cat a",
    "python3 -v",
    "yarn --version",
    "node a.js --version",
    // Unknown programs, and names the text does not show.
    "mytool a",
    "./cat a",
    "$tool a",
    "ca$x a",
    "python3 -c 'print(1)'",
    "sh -c 'cat a'",
    "eval cat a",
    ". ./env; cat a",
    "sudo cat a",
    "ssh h cat a",
    // Variables and words that could hold an option.
    "sed -n 1p $f",
    'sed -n 1p "$f"',
    'for f in -i a; do sed -n 1p "$f"; done',
    "x='-i'; sed -n 1p \"$x\"",
    'x="-i"; sed -n 1p "$x"',
    'x=\\-i; sed -n 1p "$x"',
    "x=''; sed -n 1p \"$x\"",
    'for f in *; do sed -n 1p "$f"; done',
    'for f in $(ls); do sed -n 1p "$f"; done',
    'f=a; for f in -i; do sed -n 1p "$f"; done',
    'read -r f; sed -n 1p "$f"',
    'g=-i; f="$g"; sed -n 1p "$f"',
    'f=/a/-i; sed -n 1p "$f:t"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'f=x-i; sed -n 1p "${f#x}"',
    "sed -n 1p *",
    "sed -n 1p {a,-i}",
    "sed -n p $(echo f) cat -i",
    "sort $x",
    'find "$x"',
    'git log "$x"',
    // Forms that change what later commands do.
    "PATH=.:$PATH; ls",
    "PATH=. ls",
    "path=(.); ls",
    "path=. ; ls",
    "chpwd_functions=x; cd a",
    "GIT_EXTERNAL_DIFF=x git diff",
    "export PATH=.; ls",
    "alias ls=rm; ls a",
    "hash -p ./x ls; ls",
    "ls() { rm a; }; ls",
    "printf -v PATH .; ls",
    "read -r PATH; ls",
    "for PATH in .; do ls; done",
    "trap 'rm a' EXIT; ls",
    "set -- a; ls",
    // Expansions that run or set something.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'echo "${x@P}"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "echo ${PATH:=.}",
    "echo $((x))",
    "cat='a[1]'; echo $((cat))",
    "((x))",
    "echo $x[1]",
    '[ "$x" -eq 1 ]',
    "[ -v x ]",
    '[[ "$x" -eq 1 ]]',
    'printf "%d" "$x"',
    'printf "$x"',
    "ls *(e:'rm a':)",
    "echo $'\\x24'",
    // Redirections.
    "cat a > b",
    "cat a > ../b",
    'cat a > "$x"',
    "cat a > ~/$x",
    "cat a > $(echo b)",
    "cat a >& b",
    "cat a <> b",
    "cat a > '~/b'",
    "cat a > /tmp/*",
    "cat a > /dev/sda",
    "cat a > >(rm b)",
    "cat <<X\n$(cat a)\nX",
    // Forms the reader does not follow.
    "case $x in a) ls;; esac",
    "x=(a b); ls",
    "",
  ])("%s", (command) => expect(reads(command)).toBe(false));

  test("a command hidden in any substitution", () => {
    for (const command of [
      "cat $(rm a)",
      'cat "$(rm a)"',
      "cat `rm a`",
      'echo "`rm a`"',
      "cat <(rm a)",
      "cat $(ls a); rm b",
      "cat $(ls a)\nrm b",
      "(ls; rm a)",
      "{ ls; rm a; }",
      "ls & rm a",
      "ls |& rm",
      'echo "$(cat "$(rm a)")"',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
      "echo ${x:-$(rm a)}",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
      'echo "${x:-`rm a`}"',
    ])
      expect([command, reads(command)]).toEqual([command, false]);
  });
});

describe("readOnlyCommand reports", () => {
  const read = (command: string): unknown => readOnlyCommand(command);

  test("the temporary files that output redirections name", () => {
    expect(read("cat a > /tmp/x; ls b >> /tmp/y/z 2>/dev/null")).toEqual({
      outputs: ["/tmp/x", "/tmp/y/z"],
      readsRepository: false,
    });
  });

  test("a git command", () => {
    expect(read("x=$(git log -1); echo $x")).toEqual({
      outputs: [],
      readsRepository: true,
    });
  });
});
