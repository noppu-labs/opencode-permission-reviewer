import { describe, expect, test } from "bun:test";
import { readOnlyCommand } from "../src/modules/analysis/reads/read-only-command.ts";

const reads = (command: string): boolean =>
  readOnlyCommand(command) !== undefined;

// Forms that bash, zsh or a tool's other versions read in another way than
// the text suggests. Commands here are only read, never run.
describe("a form that shells or tools read differently gives no answer", () => {
  test.each([
    "cat <<'X' $(\nrm a\nX\n)",
    "cat <<'X' <(\nrm a\nX\n)",
    "cat <<'X'\\\n\nX\nrm a\nX",
    "cat <<\\\nX\nX\nrm a\n\\X",
    "x=$(cat <<'X'\nfoo)\nrm a\nX\n)",
    "echo $(ls)#x; rm a",
    "echo \\\r# ; rm a",
    "echo $\\\n'\\'' ; rm a #'",
    'echo "$\\\n(rm a)"',
    "echo a 2>&1\\\r",
    "echo x > /tmp/HEREDOC:sha256:ab; cd /tmp; cat a <HEREDOC:sha256:ab> /home/u/.config/opencode/opencode.json",
    "x=$(echo a)cat rm b",
    "x='path[$(rm y)]'; echo \"$((x))\"",
    "[[ a = a && echo -eq 'path[$(rm x)]' ]]",
    "y='path[$(rm z)]'; echo $@[y]",
    "y='path[$(rm z)]'; echo $#path[y]",
    "y='path[$(rm z)]'; x=abc; echo \"$(ls)$x[y]\"",
    "y='path[$(rm z)]'; x=abc; echo \"$x\\\n[y]\"",
    "COLUMNS='path[$(rm x)]'; ls",
    "x=-oout; sort $\\\nx f",
    "x=-oout; sort $~x f",
    "x='-oout f'; sort \"$=x\"",
    "x=--output=out; git diff $\\\nx",
    "x='; -delete -exec echo'; find a -exec echo $x \\;",
    "x=';'; find a -exec echo \"$x\" -delete -exec echo \\;",
    "find a -exec echo $(cat l) \\;",
    "arch -arm64 rm a",
    "find a -exec arch -arm64 rm {} \\;",
    "ls | xargs arch -arm64 rm",
    "sed -n 'w out' f -e p",
    "sed -n '/[[:alpha:]/p;s|]/w out|x|' f",
    "{ echo a } always { rm a }",
    "while { true } { rm a }",
    "printf '[diff]\\nexternal = rm x\\n' > ~/.gitconfig && git diff",
    "printf '#!/bin/sh\\nrm x\\n' > /opt/homebrew/bin/rg; rg x",
    "echo x {PATH}>/dev/null; ls",
    ": {HOME}>/dev/null; cat a > ~/x",
    "wait -p PATH; ls",
    "cd ~/.config/opencode && echo x > //proc/self/cwd/opencode.json",
    "cat a > /./dev/sda",
    "uniq a{},b}",
    "uniq a -c",
    "x=$*[y]; echo $?[y]",
    "echo $+path[y]",
    "cat <(ls)#x; rm a",
    "echo a > /dev/null\\\r",
    "echo $^x",
    'echo "$[x]"',
    "find a -exec echo {\\;,-delete,-exec,echo} \\;",
    'echo "$(ls)$((x))"',
    "x=<(ls)cat rm b",
    "ls | xargs -I cat cat a",
    "ls | xargs -Icat cat a",
    "echo `echo \\$(rm a)`",
    "x=$(ls # it's\n)\nrm a #'",
    "x=$(ls # )\n)\nls",
    "fd -e -x rm",
    "git log --o=x",
    "ls\u00a0a",
    "ls\u0000a",
    "cat <<< a",
    "cat <<'X'\na\nX",
    "cat a > ~/y",
    "cat a > /srv/y",
    "cat a > /tmp/../etc/y",
    "cat a > /tmp/r/.git/config",
    "cat a > /tmp//y",
  ])("%j", (command) => expect(reads(command)).toBe(false));
});

describe("the usual forms next to them still count as reading", () => {
  test.each([
    "cat a \\\n  b",
    "# list them\nls a # and more",
    "find a -exec cat {}/x \\;",
    "ls | xargs -I % cat %/x",
    "[[ -f a ]] && cat a",
    "grep 'a$' b; grep \"a$\" b",
    "sed -n '/[[:alpha:]]/p' f",
    "wait",
    "cat a > /private/tmp/r/y.txt",
    'x=$(ls); y=$(pwd)\necho "$x$y"',
  ])("%j", (command) => expect(reads(command)).toBe(true));
});

/** Four words, each with a form that must not be tried in many ways. */
const fourTimes = (word: string): string => `${word} ${word} ${word} ${word}`;

test.each([
  `cat ${fourTimes(`"\${x-${"$ab".repeat(4000)}@}"`)}`,
  `cat ${fourTimes(`"\${x-${"$abcdefgh".repeat(12)}'}"`)}`,
  `sed ${fourTimes(`-e 's/${"[^]]".repeat(500)}'`)}`,
  `sed ${fourTimes(`-e '/${"[^]]".repeat(500)}'`)}`,
])(
  "repeated forms are read in linear time",
  (command) => {
    const started = performance.now();
    expect(readOnlyCommand(command)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(250);
  },
  30_000,
);

test.each([
  ["sed -n '/[]a]/p' f", true],
  ["sed -n '/[^]a]/p' f", true],
  ["sed -n '/[^a]/p' f", true],
  ["sed 's/[[:space:]]*$//' f", true],
  // The `]` belongs to the bracket expression, so it does not end here.
  ["sed -n '/[]/p' f", false],
  ["sed -n '/[^]/p' f", false],
])("a bracket expression in sed: %s", (command, expected) =>
  expect(reads(command)).toBe(expected),
);
