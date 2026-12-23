import { describe, expect, test } from "bun:test";
import { emergencyBrakeReason } from "../src/modules/analysis/brake/emergency-brake.ts";
import {
  analyzeCapability,
  collectWrites,
} from "../src/modules/analysis/capability/bash-analyzer.ts";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import {
  type LexBudget,
  MAX_SUBSTITUTION_CHARS,
} from "../src/modules/analysis/shell/shell-lex-state.ts";
import {
  type FoundOperator,
  redirectionsIn,
} from "../src/modules/analysis/shell/shell-redirection-operators.ts";
import {
  heredocPlaceholders,
  normalizeShellRedirections,
} from "../src/modules/analysis/shell/shell-redirections.ts";
import { lexSegments } from "../src/modules/analysis/shell/shell-scanner.ts";
import type { ShellToken } from "../src/modules/analysis/shell/shell-token.ts";
import { commandSegments } from "../src/modules/analysis/walk/command-segments.ts";
import { defined, request } from "./helpers.ts";

/** The tokens of the first segment, its substitutions read as the shell does. */
function tokensOf(command: string): ShellToken[] {
  const budget: LexBudget = {
    tokensRemaining: Number.POSITIVE_INFINITY,
    substitutions: "lex",
    substitutionCharsRemaining: MAX_SUBSTITUTION_CHARS,
    quoting: "finder",
  };
  return defined(lexSegments(command, budget)[0]).tokens;
}

const brake = (command: string): string | undefined =>
  emergencyBrakeReason(request({ metadata: { command } }));

/** The operators of a command that is one word. */
function operatorsOf(word: string): FoundOperator[] {
  return redirectionsIn(defined(tokensOf(word)[0]));
}

/** `word word | operator:target operator:target`. */
function split(command: string): string {
  const { tokens, redirections } = normalizeShellRedirections(
    tokensOf(command),
  );
  const words = tokens.map((token) => token.value).join(" ");
  return `${words} | ${redirections.map((found) => `${found.operator}:${found.target}`).join(" ")}`;
}

const OPERATORS = [
  ">",
  "<",
  ">>",
  ">|",
  ">&",
  "&>",
  "&>>",
  "<<",
  "<<-",
  "<<<",
  "<&",
  "<>",
];

/** Words that end in a quote, an escaped character or a substitution, and their
 *  values. */
const WORDS: [string, string][] = [
  ['"x"', "x"],
  ["'x'", "x"],
  ["\\x", "x"],
  ["$'x'", "x"],
  ['$"x"', "x"],
  ['"a b"', "a b"],
  ['a"b"', "ab"],
  ['""', ""],
  ["a''", "a"],
  ['"$(x)"', "$(x)"],
  ["`x`", "`x`"],
];

const CASES = WORDS.flatMap(([word, value]) =>
  OPERATORS.map((operator) => [word, operator, value] as const),
);

describe("a redirection operator right after a quoted word", () => {
  test.each(CASES)("%s%s starts after the word", (word, operator, value) => {
    expect(operatorsOf(`${word}${operator}log`)).toEqual([
      { index: value.length, operator },
    ]);
  });

  test("an unquoted digit after a quote belongs to the word", () => {
    expect(operatorsOf('"a"2>&1')).toEqual([{ index: 2, operator: ">&" }]);
    expect(split('echo "a"2>&1')).toBe("echo a2 | >&:1");
  });

  test("a quoted operator is text", () => {
    expect(operatorsOf(`">"'>'\\>log`)).toEqual([]);
    expect(operatorsOf('">">>log')).toEqual([{ index: 1, operator: ">>" }]);
  });
});

describe("a redirection operator right after a quoted target", () => {
  test.each([
    ['>"x">y', "echo | >:x >:y"],
    [">'x'>>y", "echo | >:x >>:y"],
    [">\\x>y", "echo | >:x >:y"],
    [">$'x'>y", "echo | >:x >:y"],
    ['<"x">y', "echo | <:x >:y"],
    ['<"x"<<<y', "echo | <:x <<<:y"],
    ['>"xy">y', "echo | >:xy >:y"],
    ['>>"x">|y', "echo | >>:x >|:y"],
    ['2>"x">&1', "echo | 2>:x >&:1"],
  ])("%s keeps both redirections", (redirections, expected) => {
    expect(split(`echo ${redirections}`)).toBe(expected);
  });
});

describe("the words and redirections of a segment", () => {
  const visible = WORDS.filter(([, value]) => value !== "").flatMap(
    ([word, value]) =>
      OPERATORS.map((operator) => [word, operator, value] as const),
  );

  test.each(visible)("%s%s keeps the word whole", (word, operator, value) => {
    expect(split(`echo ${word}${operator}log`)).toBe(
      `echo ${value} | ${operator}:log`,
    );
  });

  test.each(OPERATORS.filter((operator) => !operator.startsWith("<<")))(
    "the segment's words are the same with a space before %s",
    (operator) => {
      for (const [word] of WORDS.slice(0, 7)) {
        const [glued] = commandSegments(`cat ${word}${operator}log`);
        const [spaced] = commandSegments(`cat ${word} ${operator}log`);
        expect(glued?.tokens).toEqual(defined(spaced).tokens);
      }
    },
  );
});

describe("the emergency brake reads a quoted word before an operator", () => {
  const redirections = [
    ">log",
    "<in",
    ">>log",
    ">|log",
    ">&2",
    ">&log",
    "&>log",
    "&>>log",
    "<<<w",
    "<&3",
    "<>log",
    "<<E\nw\nE",
  ];

  test.each(redirections)(
    "the same with and without a space before %j",
    (to) => {
      for (const word of ['"/"', "'/'", "\\/", "$'/'", "/''", '"$(x)"', '"a"2'])
        expect([word, brake(`rm -rf ${word}${to}`)]).toEqual([
          word,
          brake(`rm -rf ${word} ${to}`),
        ]);
      expect(brake(`rm -rf "/"${to}`)).toBeString();
      expect(brake(`rm -rf "a"${to}`)).toBeUndefined();
    },
  );
});

/** A target after a space with an operator right after it, and every
 *  redirection the shell reads there. */
const SPACED_TARGETS: [string, string][] = [
  ["> a>>f", ">:a >>:f"],
  ['> "a">>f', ">:a >>:f"],
  ["> 'a'&>f", ">:a &>:f"],
  ['> "a">|f', ">:a >|:f"],
  ["> \\a<>f", ">:a <>:f"],
  ["< a>f", "<:a >:f"],
  ['< "a">>f', "<:a >>:f"],
  ["> a<f", ">:a <:f"],
  ['2> "a">>f', "2>:a >>:f"],
  ["&> a>f", "&>:a >:f"],
  ["> a>b>c", ">:a >:b >:c"],
  ["> a> b>c", ">:a >:b >:c"],
  ["> a2>f", ">:a2 >:f"],
  ['> "a"2>f', ">:a2 >:f"],
  ['> "2">f', ">:2 >:f"],
  [">& 2>f", ">&:2 >:f"],
  ["> a>&2", ">:a >&:2"],

  ['> "$(x)">f', ">:$(x) >:f"],
  ["> `x`>f", ">:`x` >:f"],
  ["<<< x>f", "<<<:x >:f"],
  ['<<< "x">f', "<<<:x >:f"],
  ['<<<"x">f', "<<<:x >:f"],
  ["<< E>f", "<<:E >:f"],
  ["> a<<E", ">:a <<:E"],
];

describe("a spaced target with an operator right after it", () => {
  test.each(SPACED_TARGETS)("%s keeps every target", (text, expected) => {
    expect(split(`echo ${text}`)).toBe(`echo | ${expected}`);
    expect(split(`${text} echo hi`)).toBe(`echo hi | ${expected}`);
  });

  test("reads the target alone, with its own quoting", () => {
    const { redirections } = normalizeShellRedirections(
      tokensOf('echo > "a">>f 2> b>"c"'),
    );
    expect(redirections).toEqual([
      { operator: ">", target: "a", quoted: true },
      { operator: ">>", target: "f", quoted: false },
      { operator: "2>", target: "b", quoted: false },
      { operator: ">", target: "c", quoted: true },
    ]);
  });

  test("an empty quoted target after it takes no word of the command", () => {
    expect(split("> a<<<'' echo hi")).toBe("echo hi | >:a <<<:");
    expect(split('> a>"" echo hi')).toBe("echo hi | >:a >:");
  });

  test("an operator right after a spaced operator has no target to take", () => {
    expect(split("echo > >f hi")).toBe("echo hi | >:f");
  });

  test("a heredoc after a spaced target keeps its marker", () => {
    const { segments } = parseCommand("cat > a<<E\nhi\nE");
    const { tokens } = defined(segments[0]);
    expect(
      normalizeShellRedirections(tokens).redirections.map((r) => r.operator),
    ).toEqual([">", "<<"]);
    expect(heredocPlaceholders(tokens)).toEqual([
      undefined,
      expect.stringContaining("<HEREDOC:"),
    ]);
  });

  test("a quoted target that looks like a heredoc marker is a target", () => {
    const text = "<HEREDOC:sha256:98ea6e4f216f>";
    expect(split(`echo > '${text}' hi`)).toBe(`echo hi | >:${text}`);
    expect(split(`echo > '${text}'>f hi`)).toBe(`echo hi | >:${text} >:f`);
    expect(split(`echo > ${text} hi`)).toBe("echo hi | ");
  });

  test("many targets are read in linear time", () => {
    const start = performance.now();
    expect(split(`echo ${"> a>b ".repeat(20_000)}`)).toStartWith("echo | ");
    expect(split(`echo > a${">b".repeat(60_000)}`)).toStartWith("echo | ");
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

/** Runs `command` through the capability analysis, on its own and as a
 *  command string. */
function writesOf(command: string): string[][] {
  return [command, `bash -c '${command}'`].map((text) =>
    collectWrites(parseCommand(text), "/work", "/work").writes.map(
      (write) => write.target,
    ),
  );
}

describe("the writes of a spaced target with an operator after it", () => {
  test.each([
    ["echo hi > a>>f", ["a", "f"]],
    ['echo hi > "a">>f', ["a", "f"]],
    ['echo hi > "a">|f', ["a", "f"]],
    ['echo hi > "a"&>f', ["a", "f"]],
    ['echo hi >"a">f', ["a", "f"]],
    ['echo hi 2> "a">>f', ["a", "f"]],
    ["echo hi > a>b>c", ["a", "b", "c"]],
    ["echo hi > a2>f", ["a2", "f"]],
    ["echo hi > a<f", ["a"]],
    ["cat < a>f", ["f"]],
    ['cat < "a">>f', ["f"]],
    ['cat < "a"<b', []],
    ['cat <<< "x">f', ["f"]],
  ])("%s", (command, targets) => {
    expect(writesOf(command)).toEqual([targets, targets]);
  });

  test.each([
    "echo hi > a>>/etc/hosts",
    'echo hi > "a">>/etc/hosts',
    'cat < "a">|/etc/hosts',
    "echo hi > $(echo x)>>/etc/hosts",
    "echo hi > /etc/hosts>>a",
  ])("%j is an external write", (command) => {
    for (const text of [command, `bash -c '${command}'`])
      expect(
        analyzeCapability(parseCommand(text), "/work", "/work").actionClass
          .value,
      ).toBe("external-write");
  });
});

describe("the emergency brake reads both targets", () => {
  test.each([
    "echo hi > a>>",
    'echo hi > "a">>',
    'echo hi > "a">|',
    'echo hi > "a"&>',
    'echo hi 2> "a">',
    "cat < a>",
    'cat < "a">>',
    'cat <<< "a">',
    "echo hi > a>b>",
    "echo hi > a2>",
    "echo hi > $(echo x)>",
  ])("%s", (command) => {
    for (const quote of [
      (text: string): string => text,
      (text: string): string => `bash -c '${text}'`,
      (text: string): string => `ssh h '${text}'`,
    ]) {
      expect(brake(quote(`${command}/dev/sda`))).toBeString();
      expect(brake(quote(`${command}/dev/null`))).toBeUndefined();
    }
  });
});

/** `[word][word] operator:target`: brackets show an empty word. */
function bracketed(command: string): string {
  const { tokens, redirections } = normalizeShellRedirections(
    tokensOf(command),
  );
  const words = tokens.map((token) => `[${token.value}]`).join("");
  return [
    words,
    ...redirections.map((found) => `${found.operator}:${found.target}`),
  ].join(" ");
}

describe("a number or an empty quote right before an operator", () => {
  test.each([
    ['echo "2">log', "[echo][2] >:log"],
    ["echo '2'>>log", "[echo][2] >>:log"],
    ["echo \\2>log", "[echo][2] >:log"],
    ["echo $'2'>log", "[echo][2] >:log"],
    ['echo $"2">log', "[echo][2] >:log"],
    ['echo "10">log', "[echo][10] >:log"],
    ['echo 2""3>log', "[echo][23] >:log"],
    ['echo "2"3>log', "[echo][23] >:log"],
    ['echo ""2>log', "[echo][2] >:log"],
    ["echo 2''>log", "[echo][2] >:log"],
    ['. "2">| log', "[.][2] >|:log"],
    ['echo "2"&>log', "[echo][2] &>:log"],
    ['echo "2">&1', "[echo][2] >&:1"],
    ['cat "2"<a b', "[cat][2][b] <:a"],
    ['cat "2"<<<a', "[cat][2] <<<:a"],
    ['echo "2">a>b', "[echo][2] >:a >:b"],
    ['cat ""<a', "[cat][] <:a"],
    ["echo ''>log hi", "[echo][][hi] >:log"],
    ['echo $"">>log', "[echo][] >>:log"],
    ['"">log echo', "[][echo] >:log"],
    ['> "">f echo', "[echo] >: >:f"],
  ])("%j has a word before the operator", (command, expected) => {
    expect(bracketed(command)).toBe(expected);
  });

  test.each([
    ["echo 2>log", "[echo] 2>:log"],
    ["echo a 2>>log", "[echo][a] 2>>:log"],
    ["echo 10>log", "[echo] 10>:log"],
    ['echo "a" 2>"log"', "[echo][a] 2>:log"],
    ["echo 2>&1", "[echo] 2>&:1"],
    ["cat 3<a", "[cat] 3<:a"],
    ["echo 2\\\n>log", "[echo] 2>:log"],
    ["echo \\\n>log", "[echo] >:log"],
  ])("%j has a descriptor, or no word", (command, expected) => {
    expect(bracketed(command)).toBe(expected);
  });

  test("a word that ends in a digit stays a word", () => {
    expect(bracketed("echo a2>log")).toBe("[echo][a2] >:log");
    expect(bracketed('echo "a"2>log')).toBe("[echo][a2] >:log");
  });

  test("reads as the form with a space before the operator", () => {
    for (const word of ['"2"', "'2'", "\\2", '2""3', '""', "''", "a2"])
      for (const operator of OPERATORS)
        for (const command of [
          `echo ${word}${operator}log b`,
          `> ${word}${operator}log b`,
        ])
          expect(bracketed(command)).toBe(
            bracketed(
              command.replace(`${word}${operator}`, `${word} ${operator}`),
            ),
          );
  });

  test.each([
    ['tee "2">log', ["2", "log"]],
    ["touch \\2>log", ["2", "log"]],
    ['tee "2">&1', ["2"]],
    ['rm 2""3>>log', ["23", "log"]],
    ["tee b 2>log", ["b", "log"]],
  ])("%j writes %j", (command, targets) => {
    expect(writesOf(command)).toEqual([targets, targets]);
  });

  test("the script of a quoted number is run", () => {
    for (const command of ['. "2">| log', "bash -c '. \"2\">| log'"])
      expect(
        analyzeCapability(parseCommand(command), "/work", "/work").executesCode
          .value,
      ).toBe(true);
  });

  test("the emergency brake still reads the target", () => {
    for (const word of ['"2"', "\\2", '""', "2"])
      for (const operator of [">", ">>", ">|", "&>"]) {
        const command = `echo ${word}${operator}/dev/sda`;
        expect(brake(command)).toBeString();
        expect(brake(`bash -c '${command}'`)).toBeString();
      }
  });
});

describe("an empty word that leaves the script on stdin", () => {
  const script = "rm -rf /";
  const forms = (head: string): string[] => [
    `${head} ""<<'E'\n${script}\nE`,
    `${head} "" <<'E'\n${script}\nE`,
    `${head} ""<<<'${script}'`,
    `cat <<'E' | ${head} "">log\n${script}\nE`,
  ];

  test.each(["ssh h", "ssh -t h", "ssh -p 22 u@h --", "autossh -M 0 h"])(
    "%s with an empty remote command runs its stdin",
    (head) => {
      for (const command of forms(head)) expect(brake(command)).toBeString();
    },
  );

  test("ssh with a remote command does not", () => {
    for (const command of [
      ...forms("ssh h cat"),
      `ssh h "2"<<'E'\n${script}\nE`,
      `ssh h "" ""<<'E'\n${script}\nE`,
    ])
      expect(brake(command)).toBeUndefined();
  });

  test.each(["node", "node --", "perl", "ruby -w"])(
    "%s with an empty operand runs its stdin",
    (head) => {
      for (const command of forms(head))
        expect(
          analyzeCapability(parseCommand(command), "/work", "/work")
            .createsAdHocCode.value,
        ).toBe(true);
    },
  );

  test.each(["sudo -i bash", "sudo -s bash", "bash", "sh -e", "bash --"])(
    "%s with an empty script name counts as reading stdin",
    (head) => {
      for (const command of forms(head)) expect(brake(command)).toBeString();
    },
  );

  test("a script name after the empty word is the script", () => {
    for (const head of ["sudo -i bash", "bash", "bash --"])
      expect(brake(`${head} "" run.sh<<'E'\n${script}\nE`)).toBeUndefined();
  });
});

describe("a quoted word keeps its quotes when an operator follows", () => {
  const facts = (command: string): unknown[] => {
    const parsed = parseCommand(command);
    const { actionClass, writeEffects } = analyzeCapability(
      parsed,
      "/work",
      "/work",
    );
    return [
      actionClass.value,
      writeEffects.externalWrite.value,
      collectWrites(parsed, "/work", "/work").writes,
    ];
  };

  test.each([
    'touch "$HOME/.zshrc"',
    'touch "$(echo x)"',
    "touch '$HOME/x'",
    "touch \\$HOME/x",
    'touch "a"$HOME',
    "touch '*'",
    'touch "~/x"',
    "touch $'a*'",
    'touch "`echo x`"',
  ])("%s reads the same with and without a space", (command) => {
    for (const operator of [">", ">>", ">|", "&>"])
      expect(facts(`${command}${operator}log`)).toEqual(
        facts(`${command} ${operator}log`),
      );
  });

  test("a target in double quotes leaves the quotes of the word as they are", () => {
    const words = [
      "'$HOME/x'",
      "\\$HOME/x",
      "'`x`'",
      "'$(x)'",
      '"\\$HOME/x"',
      '"\\`x\\`"',
      `'$a'"$b"`,
      `"$a"'$b'`,
      `'a"$b'`,
      "$'$HOME/x'",
      '$"$HOME/x"',
      `"\${HOME}/x"`,
      `"$(echo "a b")"`,
      `"a"\\$b'c'`,
    ];
    for (const word of words)
      for (const target of ["log", '"log"', "'log'", '"$t"', "'$t'", 'l"o"g'])
        for (const operator of [">", ">>", "&>", "<"])
          expect(facts(`touch ${word}${operator}${target}`)).toEqual(
            facts(`touch ${word} ${operator}${target}`),
          );
  });

  test("an expansion in double quotes is an unknown path", () => {
    expect(facts('touch "$HOME/.zshrc">log').slice(0, 2)).toEqual([
      "external-write",
      true,
    ]);
    expect(facts("touch '$HOME/x'>log")[0]).toBe("workspace-write");
  });
});
