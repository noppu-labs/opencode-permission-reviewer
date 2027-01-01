// Which commands run the script their stdin carries, when an empty word, `-` or more than one input is around.
import { describe, expect, test } from "bun:test";
import { emergencyBrakeReason } from "../src/modules/analysis/brake/emergency-brake.ts";
import { analyzeCapability } from "../src/modules/analysis/capability/bash-analyzer.ts";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import { catPassesStdin } from "../src/modules/analysis/shell/shell-script-readers.ts";
import { request } from "./helpers.ts";

const SCRIPT = "rm -rf /";

const brake = (command: string): string | undefined =>
  emergencyBrakeReason(request({ metadata: { command } }));

const createsCode = (command: string): boolean | "unknown" =>
  analyzeCapability(parseCommand(command), "/work", "/work").createsAdHocCode
    .value;

/** `head` with the script as its heredoc, its here-string, and through a
 *  `cat` before it. */
const fed = (head: string): string[] => [
  `${head} <<'E'\n${SCRIPT}\nE`,
  `${head} <<<'${SCRIPT}'`,
  `cat <<'E' | ${head}\n${SCRIPT}\nE`,
];

describe("an empty word after -s", () => {
  test.each([
    'bash -s "" -n',
    "sh -s '' --help",
    'zsh -s "" --version',
    'dash -cs "" -n',
    'env A=1 bash -s "" -n',
    'sudo bash -s "" -n',
  ])("%s runs its stdin", (head) => {
    for (const command of fed(head)) expect(brake(command)).toBeString();
  });

  test.each(["bash -s -n", "bash -n -s ''", "bash --version -s ''"])(
    "%s runs nothing",
    (head) => {
      for (const command of fed(head)) expect(brake(command)).toBeUndefined();
    },
  );
});

describe("a wrapper that joins its words into a command line", () => {
  test.each([
    "sudo -i",
    "sudo -s",
    "sudo --login",
    "sudo --shell",
    "sudo --log",
    "sudo -ni",
    "sudo -u root -i",
    "sudo -iu root",
    "sudo -i --",
    "sudo A=1 -s",
    "env sudo -i",
    "run0 -i",
    "run0 --via-shell",
    "ssh h",
    "watch",
  ])("%s drops an empty word", (wrapper) => {
    for (const command of [
      `${wrapper} "">log rm -rf /`,
      `${wrapper} "" >log rm -rf /`,
      `${wrapper} "" '' rm -rf /`,
      `${wrapper} env "">log rm -rf /`,
      `${wrapper} ""<<'E' bash\n${SCRIPT}\nE`,
      `${wrapper} bash "" <<'E'\n${SCRIPT}\nE`,
    ])
      expect([command, brake(command)]).toEqual([command, expect.any(String)]);
  });

  test("sudo -i gives the shell inside it the next word", () => {
    expect(brake(`sudo -i bash -c "">log '${SCRIPT}'`)).toBeString();
    expect(brake(`sudo -s cat "" <<'E' | bash\n${SCRIPT}\nE`)).toBeString();
  });

  test.each([
    "sudo",
    "sudo -n",
    "sudo -u -i",
    "sudo -pi",
    "sudo --",
    "run0",
    "env",
    "nohup",
    "watch -x",
  ])("%s runs the empty word", (wrapper) => {
    expect(brake(`${wrapper} "">log rm -rf /`)).toBeUndefined();
    expect(brake(`${wrapper} "" rm -rf /`)).toBeUndefined();
  });
});

describe("a cat that passes its stdin on", () => {
  const passes = (words: string[]): boolean =>
    catPassesStdin(["cat", ...words].map((value) => ({ raw: value, value })));

  test.each([
    [],
    ["-u"],
    ["-uu"],
    ["--"],
    ["-"],
    ["-", ""],
    ["", "-"],
    ["-", "x"],
    ["x", "-"],
    ["-u", "2", "-"],
    ["--", "x", "-"],
    ["x", "-n", "-"],
  ])("cat %j does", (...words: string[]) => {
    expect(passes(words.flat())).toBe(true);
  });

  test.each([[[""]], [["x"]], [["-n"]], [["-n", "-"]], [["--", "-u"]]])(
    "cat %j does not",
    (words) => {
      expect(passes(words)).toBe(false);
    },
  );

  test("its script reaches the shell behind the pipe", () => {
    for (const words of ['- ""', '"" -', "- x", '- "2"']) {
      expect(brake(`cat ${words}<<'E' | sh\n${SCRIPT}\nE`)).toBeString();
      expect(brake(`cat ${words} <<<'${SCRIPT}' | sh`)).toBeString();
    }
    expect(brake(`cat ""<<'E' | sh\n${SCRIPT}\nE`)).toBeUndefined();
  });
});

describe("an empty or `-` operand of an interpreter", () => {
  test.each([
    'node ""',
    'nodejs ""',
    'node22 ""',
    'perl ""',
    'ruby ""',
    'node -- ""',
    "python3 -- -",
    "php --",
    'php -- ""',
    "php -- x",
  ])("%s runs its stdin", (head) => {
    for (const command of fed(head)) expect(createsCode(command)).toBe(true);
  });

  test.each([
    'python3 ""',
    'php ""',
    'bun ""',
    'python3 -- ""',
    "node -- x",
    "python3 -- x",
  ])("%s does not", (head) => {
    for (const command of fed(head))
      expect(createsCode(command)).not.toBe(true);
  });
});

describe("interpreter options before a stdin script", () => {
  test.each(["python3 -I x.py", "perl -W x.pl"])(
    "%s treats stdin as data",
    (head) => {
      for (const command of fed(head))
        expect(createsCode(command)).not.toBe(true);
    },
  );

  test.each([
    "python3 -I",
    "python3 -s",
    "python3 -I -",
    "python3 -W ignore",
    "perl -I lib",
    "ruby -E utf-8",
  ])("%s reads its program from stdin", (head) => {
    for (const command of fed(head)) expect(createsCode(command)).toBe(true);
  });
});

describe("a shell without `&>`", () => {
  // dash and other POSIX shells end the command at the `&` and run the rest.
  test.each([
    'env ""&>log rm -rf /',
    "echo hi &>log rm -rf /",
    "echo hi &>>log rm -rf /",
    "sh -c 'echo hi &>log rm -rf /'",
    "echo hi &>a &>b rm -rf /",
    "sh <<'E'\necho hi &>log rm -rf /\nE",
    "sh <<'E' &>log x\nrm -rf /\nE",
    // The `&>` is there only once the quotes and escapes are read.
    `dash -c '""&'$'>log rm -rf /'`,
    `dash -c '"2"&'$'>>log rm -rf /'`,
    `dash -c '""&'$">log rm -rf /"`,
    `dash -c $'""\\x26>log rm -rf /'`,
    `dash -c $'""\\46>log rm -rf /'`,
    `dash -c $'""&\\x3elog rm -rf /'`,
    `dash -c $'""\\x26\\x3elog rm -rf /'`,
    `dash -c '""&'\\>'log rm -rf /'`,
    `env dash -c 'echo a &'""$'>log rm -rf /'`,
    // Read by dash itself, a `$'` is a `$` and a plain quote.
    `dash -c '"2"&>"l'$'og\\x22 '$'\\x22" rm -rf /'`,
    `echo $'a\\' &>log rm -rf / ; echo '`,
    // zsh drops the backslash of an escape it does not know.
    `dash -c $'""\\&>log rm -rf /'`,
    `dash -c $'""&\\>log rm -rf /'`,
    `dash -c $'""&>log\\ rm -rf /'`,
    // bash 3.2 keeps `\\u0020` as text.
    `dash -c "''&"">'"$'l\\'og\\u0020"" rm -rf /'`,
  ])("%j may run the words after the target", (command) => {
    expect(brake(command)).toBeString();
  });

  test.each([
    "rm -rf ./build &>/dev/null",
    "echo hi &>log rm -rf ./x",
    "echo rm -rf / &>log",
    "echo '&>log' rm -rf /",
    "echo hi \\&\\>log rm -rf /",
    "echo hi >&2 rm -rf /",
  ])("%j does not", (command) => {
    expect(brake(command)).toBeUndefined();
  });
});
