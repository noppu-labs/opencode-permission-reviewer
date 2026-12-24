import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const RUNNER = `${import.meta.dir}/fixtures/protected-config-home-runner.ts`;
/** The session's folder, three levels below the home directory. */
const PROJECT = "x/y/project";
const DOWN = "cd a/b/c";
const UP = "cd ../../..";
const NOTE = "<<'E'\nprint('a note')\nE";

interface Row {
  command: string;
  expected: boolean;
  /** Below the home directory; the project when left out. */
  start?: string;
  root?: string;
  workdir?: string;
  /** Below the home directory, for folders that no `cd` names. */
  also?: string;
}

const routed = (command: string, extra: Partial<Row> = {}): Row => ({
  command,
  expected: true,
  ...extra,
});
const left = (command: string, extra: Partial<Row> = {}): Row => ({
  command,
  expected: false,
  ...extra,
});

/** More commands than the parser reads. */
const LONG = "; mytool".repeat(5000);

const GROUPS: Record<string, Row[]> = {
  "steps that stay in the project are not routed": [
    left(`${DOWN} && cat x; ${UP} && mytool`),
    left(`${DOWN}\n${UP} && mytool`),
    left(`cd a/b && cat x; ${UP} && mytool`, { root: "x/y" }),
    left(`${DOWN} && cat x; ${UP} && mytool`, { start: "x/y/link" }),
    left(`${DOWN} && python3 - ${NOTE}\n${UP} && mytool`),
    left(`${DOWN} && bun - ${NOTE}\n${UP} && mytool`),
    left(`${DOWN} && node ${NOTE}\n${UP} && mytool`),
    left(`${DOWN} && python3 -c 'x = 1'; ${UP} && mytool`),
    left(`${DOWN} && bun -e "x = 1"; ${UP} && mytool`),
    left(`${DOWN}; ${UP} && mytool ${NOTE}`),
    left(`${DOWN}; ${UP} && mytool ${NOTE}\nmytool`),
    left(`${DOWN} && cat x | grep y; ${UP} && (mytool & wait); mytool`),
    left("cd b/c/d/e; cd ../../../.. && mytool", { workdir: "a" }),
    left(`${DOWN} && cat "$(ls x)"; ${UP} && mytool`),
    left(`${DOWN}; ${UP} && X=1 mytool . "$(mytool a)"`),
    left(`${DOWN}; ${UP} && printf '%s\\n' x && mytool`),
    left(`${DOWN}; ${UP} && print v && print > y x && mytool -v`),
    left(`${DOWN}; ${UP} && printf '%s\\n' "a -v b"`),
    left(`${DOWN}; ${UP} && printf '%s\\n' "$X"; print x "$X" -v`),
  ],
  "a step after a command that the text does not show is routed": [
    ...[
      "mytool",
      "python3 x.py",
      "python3 -m x",
      "python3 - < x",
      "python3 -c $X",
      'python3 -c "$X"',
      "python3 -c 'x' y",
      "bun x.ts",
      "node -r ./x -e 'y'",
      "mkdir x",
      "cat x | mytool",
      'cat "$(mytool)"',
      `mytool ${NOTE}\n`,
      `python3 - ${NOTE.replace("\n", " < x\n")}\n`,
      `python3 - ${NOTE.replace("\n", " | mytool\n")}\n`,
      `python3 x.py ${NOTE}\n`,
      `python3 - ${NOTE.replace("'E'", "E").replace("a note", "$X")}\n`,
    ].map((command) =>
      routed(`${DOWN}; ${command};${UP} && mytool`.replace("\n;", "\n")),
    ),
  ],
  "steps out of the project are routed": [
    routed("cd ~ && mytool"),
    routed(`${UP} && mytool`),
    routed(`${DOWN}; ${UP}/.. && cat x; ${UP} && mytool`),
    routed(`${DOWN}; ${UP}; ${UP} && mytool`),
    routed(`${DOWN} && cat x; ${UP} && mytool`, { also: ".config/opencode" }),
    routed("cd x/y/project; cd . && mytool", { workdir: "../../.." }),
    routed("mytool", { also: ".config/opencode" }),
  ],
  "a session in the home directory is routed": [
    routed("cd x/y && cd ../.. && cd . && mytool", { start: "", root: "" }),
    routed("cd x/y && cd ../.. && cd . && mytool", { start: "x/home" }),
    routed("cd a && cd .. && cd . && mytool", { start: ".config/opencode" }),
    routed("cd . && mytool", { start: ".config/opencode/a" }),
  ],
  "a step that may not have run is routed": [
    routed(`cd no/such; ${UP} && mytool`),
    routed(`cd a/b/file; ${UP} && mytool`),
    routed(`cd a/closed/c; ${UP} && mytool`),
    routed(`ls x && ${DOWN}; ${UP} && mytool`),
    routed(`${DOWN}; ls x && ${UP} && mytool`),
    routed(`ls x || ${DOWN}; ${UP} && mytool`),
    routed(`(${DOWN}); ${UP} && mytool`),
    routed(`if x; then ${DOWN}; fi; ${UP} && mytool`),
    routed(`${DOWN} & ${UP} && mytool`),
    routed(`${DOWN} && ls x & ls x; ${UP} && mytool`),
    routed(`${DOWN} | cat; ${UP} && mytool`),
    routed(
      `python3 - ${NOTE.replace("\nE", "\n E")}\n${DOWN}; ${UP} && mytool`,
    ),
    routed(`${DOWN} # ${UP}\n${UP} && mytool; ${UP} && mytool`),
    routed(`${DOWN}\r\n${UP} && mytool`),
    routed(`${DOWN} && python3 - <<'E'\r\nx\nE\n${UP} && mytool`),
    routed(`${DOWN} && cat x\r\n${UP} && mytool`),
  ],
  "a command that is not read to its end is routed": [
    routed(`${DOWN}; ${UP}${LONG}`),
    routed(`${DOWN}; ${UP} && mytool <<'E'\nx`),
    routed(`${DOWN} && python3 - <<'E'\nx\n${UP} && mytool`),
  ],
  "a step that may run more than once is routed": [
    routed(`${DOWN}; while x; do ${UP}; done; mytool`),
    routed(`${DOWN}; for i in 1 2; ${UP}; mytool`),
    routed(`${DOWN}; repeat 2 ${UP}; mytool`),
    routed(`${DOWN}; f() ${UP}; f; f; mytool`),
    routed(`${DOWN}; ${UP}; bash -c '${UP} && mytool'`),
    routed(`${DOWN}; ${UP}; X=$(${UP}; mytool)`),
    routed(`${DOWN}; ${UP}; mytool "$(${UP}; mytool)"`),
    routed(`${DOWN}; ${UP}; (${UP}; mytool)`),
    routed(`${DOWN}; ${UP}; bash ${NOTE.replace("print('a note')", UP)}`),
  ],
  "a step down after another command is routed": [
    routed(`ls x; ${DOWN}; ${UP} && mytool`),
    routed(`${DOWN} && ls x; ${UP} && ls x; ${DOWN}; ${UP}; mytool`),
    routed(`ls x && ${DOWN}; ${UP} && mytool`),
  ],
  "a step after folders were renamed or linked is routed": [
    routed(`${DOWN}; mv ../../../a ../../../b; ${UP} && mytool`),
    routed(`${DOWN}; git mv ../../../a ../../../b; ${UP} && mytool`),
    routed(`${DOWN}; /bin/mv ../../../a ../../../b; ${UP} && mytool`),
    routed(`${DOWN}; bash -c 'mv ../../../a ../../../b'; ${UP} && mytool`),
    routed(
      `${DOWN}; python3 - ${NOTE.replace("print(", "os.rename('a', ")}\n${UP} && mytool`,
    ),
    routed(`${DOWN}; git 'm'v ../../../a ../../../b; ${UP} && mytool`),
    routed(`${DOWN}; python3 -c 'x("trash", y)'; ${UP} && mytool`),
    routed(`${DOWN}; ln -s x y; ${UP} && mytool`),
    ...["trash", "trash-put", "gio trash", "gmv"].map((name) =>
      routed(`${DOWN}; ${name} ../../b; ${UP} && mytool`),
    ),
  ],
  "a step through a link is routed": [
    routed(`cd out/b/c; ${UP} && mytool`),
    routed(`cd in/b/c; ${UP} && mytool`),
  ],
  "a command that can move the shell is routed": [
    "$X",
    "X=1 $X",
    "X=$(mytool) $X",
    "`mytool`",
    "eval $X",
    "source x",
    ". ./x",
    "X=1 . ./x",
    `source /dev/stdin ${NOTE}`,
    `eval "$(cat ${NOTE}\n)"`,
    "pushd a; mytool",
    "popd; mytool",
    "CDPATH=x",
    "cdpath[1]=x",
    "PWD=$X",
    "add-zsh-hook chpwd mytool",
    "fc -s",
    "alias mytool=$X",
    "aliases[mytool]=$X",
    "read 'functions[mytool]' < x",
    "functions=(mytool $X)",
    "functions+=(mytool $X)",
    "aliases=(mytool $X)",
    "aliases+=(mytool $X)",
    "set -A $X",
    "typeset $X",
    "declare $X",
    "local $X",
    "export $X",
    "readonly $X",
    "read $X",
    "zstyle -e x y $X",
    "if x; then $X; fi",
    "trap $X DEBUG",
    "builtin $X",
    "noglob $X",
    "emulate sh -c $X",
    "autoload mytool",
    "mapfile -C $X",
    "readarray -C $X",
    "nocorrect $X",
    "repeat 2 $X",
    "coproc $X",
    "exec $X",
    "command $X",
    "enable -f x $X",
    "f() { mytool; }",
    "function f { mytool; }",
    "function f { eval $X }; f",
    "function f { source x }\nf",
    "function { eval $X }",
    'printf -v "$Y" %s "$X"; mytool',
    'print -v "$Y" "$X"; mytool',
    'print -r -v "$Y" "$X"; mytool',
    'print -rv "$Y" "$X"; mytool',
    'print -rv"$Y" "$X"; mytool',
    'print -u 1 -v "$Y" "$X"; mytool',
    'printf "-v" "$Y" %s "$X"; mytool',
    'printf -"v" "$Y" %s "$X"; mytool',
    'pr"int" -v "$Y" "$X"; mytool',
    'printf $O "$Y" "$X"; mytool',
    'printf "$O" "$Y" "$X"; mytool',
    'printf > x $O "$Y" "$X"; mytool',
    'A=1 printf $O "$Y" "$X"; mytool',
    "print `mytool` $X; mytool",
    'print {-v,"$Y"} "$X"; mytool',
    'print \\-v "$Y" "$X"; mytool',
    'print ?v "$Y" "$X"; mytool',
    'print *v "$Y" "$X"; mytool',
    'print [-]v "$Y" "$X"; mytool',
    "{mytool,x}",
    "'mytool'",
    "..",
    "../..",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'mytool "${ $X; }"',
  ].flatMap((command) => [
    routed(`${DOWN}; ${UP}; ${command}`),
    routed(`${DOWN}; ${command}; ${UP} && mytool`),
  ]),
  "a path the shell may read in its own way is routed": [
    routed(`${DOWN}; cd -; cd - && mytool; ${UP}`),
    routed(`cd -P a/b/c; ${UP} && mytool`),
    routed(`cd a b; ${UP} && mytool`),
    routed(`cd +1; ${UP} && mytool`, { root: "x" }),
    routed(`cd =a; ${UP} && mytool`, { root: "x" }),
    routed(`cd 'a'/b/c; ${UP} && mytool`),
    routed(`cd a/../a/b; ${UP} && mytool`, { root: "x" }),
    routed(`X=1 ${DOWN}; ${UP} && mytool`),
    routed(`${DOWN} > a; ${UP} && mytool`),
    routed(`cd A/B/C; ${UP} && mytool`),
  ],
};
const ROWS = Object.values(GROUPS).flat();

let home = "";
const answers = new Map<Row, boolean>();

/** The folders OpenCode asks about: that of every `cd`, from the folder the
 *  command starts in. */
function foldersOf(row: Row, start: string): string[] {
  const from = resolve(start, row.workdir ?? "");
  const steps = [...row.command.matchAll(/\bcd ([^\s;&|)"']+)/g)]
    .map(([, path = ""]) => resolve(from, path.replace(/^~/, home)))
    .filter((path) => !path.startsWith(`${start}/`));
  const also = row.also === undefined ? [] : [join(home, row.also)];
  return [...new Set([...steps, ...also])].map((path) => `${path}/*`);
}

function ask(rows: readonly Row[], more: Record<string, string>): boolean[] {
  const input = rows.map((row) => {
    const start = join(home, row.start ?? PROJECT);
    const root = join(home, row.root ?? row.start ?? PROJECT);
    const { command, workdir } = row;
    return { command, workdir, start, root, folders: foldersOf(row, start) };
  });
  const run = Bun.spawnSync({
    cmd: [process.execPath, RUNNER],
    stdin: new TextEncoder().encode(JSON.stringify(input)),
    env: { HOME: home, PATH: process.env.PATH ?? "", ...more },
    timeout: 120_000,
    killSignal: "SIGKILL",
  });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  return JSON.parse(run.stdout.toString()) as boolean[];
}

beforeAll(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "folders-")));
  const project = join(home, PROJECT);
  for (const path of ["a/b/c/d/e", "a/closed/c", "+1/b/c", "=a/b/c"])
    mkdirSync(join(project, path), { recursive: true });
  mkdirSync(join(home, "elsewhere/b/c"), { recursive: true });
  mkdirSync(join(home, ".config/opencode/a"), { recursive: true });
  await Bun.write(join(project, "a/b/file"), "");
  symlinkSync(join(home, "elsewhere"), join(project, "out"));
  symlinkSync(join(project, "a"), join(project, "in"));
  symlinkSync(project, join(home, "x/y/link"));
  symlinkSync(home, join(home, "x/home"));
  chmodSync(join(project, "a/closed/c"), 0);
  ask(ROWS, {}).forEach((answer, index) => {
    answers.set(ROWS[index] as Row, answer);
  });
});

afterAll(() => {
  if (home === "") return;
  chmodSync(join(home, PROJECT, "a/closed/c"), 0o700);
  rmSync(home, { recursive: true, force: true });
});

for (const [name, rows] of Object.entries(GROUPS))
  describe(name, () => {
    test.each(rows.map((row) => [row.command.slice(0, 200), row] as const))(
      "%s",
      (_command, row) => {
        expect(answers.get(row)).toBe(row.expected);
      },
    );
  });

test("a search path for folders in the environment is routed", () => {
  const command = `${DOWN} && cat x; ${UP} && mytool`;
  expect(ask([left(command)], { CDPATH: "/srv" })).toEqual([true]);
});
