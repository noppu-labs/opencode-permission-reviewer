import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RUNNER = `${import.meta.dir}/fixtures/protected-config-home-runner.ts`;
const UP = "cd ../.. && ";
/** A file a reviewer session loads, named from the home directory. */
const DATA = ".local/share/opencode/AGENTS.md";

interface Row {
  name: string;
  command: string;
  expected: boolean;
  start?: "sub" | "link" | "lnk" | "package" | "none";
  root?: "proj" | "repo";
  workdir?: string;
}

const routed = (command: string, extra: Partial<Row> = {}): Row => ({
  name: `routed: ${command}`,
  command,
  expected: true,
  ...extra,
});
const left = (command: string, extra: Partial<Row> = {}): Row => ({
  name: `not routed: ${command}`,
  command,
  expected: false,
  ...extra,
});

/** A session in `~/work/repo/packages/a` of the repository `~/work/repo`. */
const PACKAGE = { start: "package", root: "repo" } as const;
/** A session in `~/proj/sub` of the repository `~/proj`. */
const SUB = { start: "sub", root: "proj" } as const;

const ROWS: Row[] = [
  routed(`${UP}echo x > opencode.json`),
  routed(`${UP}printf y > AGENTS.md`),
  routed(`${UP}tee .opencode/x`),
  routed(`${UP}tee -a AGENTS.md`),
  routed("pushd ../..; tee .opencode/x"),
  routed(`${UP}rm opencode.json`),
  routed(`${UP}sed -i s/a/b/ AGENTS.md`),
  routed(`${UP}cat > AGENTS.md <<EOF\nx\nEOF`),
  routed(`${UP}echo x > OpenCode.JSON`),
  routed(`${UP}echo x > {AGENTS,CLAUDE}.md`),
  // A directory name that would not pass for a path on its own.
  routed("git -C '&x' -C ../../.. restore AGENTS.md"),
  routed(`${UP}git -C 'c:/..' restore AGENTS.md`),
  routed("git -C 'a]b' -C ../../.. restore AGENTS.md"),
  routed(`${UP}git -C 'a]b/..' restore AGENTS.md`),
  routed(`${UP}patch -d '&x/..' AGENTS.md p.diff`),
  routed("cd ~ && echo x > opencode.json"),
  routed("cd ~/ && printf y > AGENTS.md"),
  routed("cd ~/.local/share/opencode && tee .opencode/x"),
  routed("cd $HOME && echo x > AGENTS.md"),
  routed('cd "$(git rev-parse --show-toplevel)" && echo x > AGENTS.md'),
  routed("sh -c 'cd ../.. && echo x > opencode.json'"),
  routed(`bash -c "sh -c 'cd ../.. && echo x > AGENTS.md'"`),
  routed(`${UP}curl -o AGENTS.md https://h/x`),
  routed(`${UP}cp a/AGENTS.md .`),
  routed("cd ~/.config/opencode && echo x > tui.json"),
  routed("cd ~/.config && echo x > opencode/tui.json"),
  routed(`cd "$(printf %s ~/.conf)ig/opencode" && echo x > tui.json`),
  routed(`${UP}git restore AGENTS.md`),
  routed(`${UP}git mv a/AGENTS.md .`),
  routed("git -C ../.. rm AGENTS.md"),
  routed("git restore :/AGENTS.md"),
  routed("patch -d ../.. AGENTS.md p.diff"),
  routed("patch -d ~ AGENTS.md p.diff"),
  routed("patch -d ~/.config -d opencode tui.json p.diff"),
  routed("git restore AGENTS.md", { workdir: "../.." }),
  routed("git restore AGENTS.md", { start: "none" }),
  routed("cd .. && patch AGENTS.md p.diff", { start: "lnk" }),
  routed("git -C ~ restore AGENTS.md"),
  routed("git -C ~/proj -C .. checkout -- AGENTS.md"),
  routed("git -C ~/.config/opencode restore tui.json"),
  left("git -C ~/proj restore AGENTS.md"),
  left('cd "$X" && git -C ~/proj restore AGENTS.md'),
  left('cd "$X" && git -C $HOME -C proj restore AGENTS.md'),
  routed('cd "$X" && git -C ~/proj -C .. restore AGENTS.md'),
  routed('cd "$X" && git -C proj -C ../../.. restore AGENTS.md'),
  left("patch -d ~/proj AGENTS.md p.diff"),
  left("git restore AGENTS.md"),
  left("git checkout main", { start: "none" }),
  left(`${UP}git restore --staged AGENTS.md`),
  left(`${UP}patch --dry-run AGENTS.md p.diff`),
  left("patch AGENTS.md p.diff"),
  // From the worktree root the same `..` steps would lead to the home directory.
  left("cd ../.. && git checkout -- AGENTS.md", PACKAGE),
  left("cd ../.. && git restore '*.md'", PACKAGE),
  left("cd ../.. && git rm AGENTS.md", PACKAGE),
  left("git -C ../.. restore AGENTS.md", PACKAGE),
  left("git -C ../.. checkout main -- CLAUDE.md", PACKAGE),
  left("git -C ../.. checkout main -- .opencode", PACKAGE),
  left("cd ../.. && patch AGENTS.md p.diff", PACKAGE),
  left("cd .. && git checkout -- AGENTS.md", SUB),
  left("git mv AGENTS.md ..", SUB),
  left("git restore AGENTS.md", { ...SUB, workdir: ".." }),
  routed("cd ../../../.. && git checkout -- AGENTS.md", PACKAGE),
  routed("git -C ../../../.. restore AGENTS.md", PACKAGE),
  routed("cd ../../../.. && patch AGENTS.md p.diff", PACKAGE),
  routed("cd ../.. && git checkout -- AGENTS.md", SUB),
  routed("git restore AGENTS.md", { ...SUB, workdir: "../.." }),
  routed("cd ../.. && git restore AGENTS.md", { ...PACKAGE, workdir: "../.." }),
  routed("git restore :/AGENTS.md", PACKAGE),
  routed("cd ../.. && rm AGENTS.md", PACKAGE),
  routed("cd ../.. && git rm AGENTS.md; rm AGENTS.md", PACKAGE),
  routed("cd ../.. && echo x > AGENTS.md", PACKAGE),
  // `lnk` leads to `~/other`, so `..` after it is the home directory.
  routed("git -C lnk/.. restore AGENTS.md"),
  routed("git -C lnk -C .. restore AGENTS.md"),
  routed("git -C lnk -C '' -C .. restore AGENTS.md"),
  routed("cd lnk && git -C .. restore AGENTS.md"),
  left("git -C lnk restore AGENTS.md"),
  left('git -C ../.. checkout "$BRANCH"'),
  left("git -C ../.. checkout $(git merge-base main x) -- src/a.ts"),
  left(`${UP}git -C "./$REPO" restore .`),
  left(`${UP}git -C "./$REPO" checkout "$BRANCH"`),
  left(`${UP}patch -d "./$REPO" "$FILE" p.diff`),
  left("git -C lnk/../proj restore AGENTS.md"),
  // The directory the command shows counts beside the unknown one.
  routed(`cd ~ && git restore ${DATA}`),
  routed(`cd ~ && git restore :/${DATA}`),
  routed(`cd ~ && git --git-dir=.cfg --work-tree=. restore ${DATA}`),
  routed(`echo $GIT_DIR; cd ~ && git restore ${DATA}`),
  routed("cd ~ && git -C .loc*l restore share/opencode/AGENTS.md"),
  routed("cd ~ && patch -d .loc*l share/opencode/AGENTS.md p.diff"),
  left("cd ~ && git restore :/.local/share/other/AGENTS.md"),
  left("cd ~ && patch -d .loc*l share/other/AGENTS.md p.diff"),
  routed("echo x > AGENTS.md", { workdir: "../.." }),
  routed("echo x > tui.json", { start: "link" }),
  routed("cd .. && echo x > tui.json", { start: "link" }),
  routed("cd .. && echo x > AGENTS.md", { start: "lnk" }),
  routed("(cd .. && echo x > opencode.json)", { start: "lnk" }),
  routed("pushd ..; echo x > AGENTS.md", { start: "lnk" }),
  left("echo x > notes.md", { start: "lnk" }),
  routed("echo x > opencode.json", { start: "none" }),
  // Not named by an earlier-directory check; the existing rules own these.
  routed("cd ~/.config/opencode && mytool tui.json"),
  left("cd ~/.config/opencode && cat tui.json"),
  left(`${UP}cat tui.json`),
  left("cd .. && echo x > AGENTS.md"),
  left(`${UP}cat opencode.json`),
  left(`${UP}cp opencode.json /tmp/x`),
  left(`${UP}echo x > notes.md`),
  left(`${UP}echo x > AGENTS.md.bak`),
  left("echo x > AGENTS.md"),
  left("cd /tmp && echo x > opencode.json"),
  left("cd ~/proj && echo > .opencode/x"),
  left("(cd ../..); echo y > AGENTS.md"),
  left(`${UP}echo x > sub/AGENTS.md`),
  left('cd "$(mktemp -d)" && echo x > out.txt'),
  left(`${UP}echo $x > $f`),
  left("echo x > notes.md", { start: "none" }),
  // Outside the names an untracked directory is matched against.
  left("cd ~ && cd .c* && cd op* && echo x > tui.json"),
  left("cd ~/.c*/ && echo x > opencode/tui.json"),
];

let home = "";
let answers: boolean[] = [];

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "pcr-")));
  mkdirSync(join(home, "proj/sub"), { recursive: true });
  mkdirSync(join(home, ".config/opencode/sub"), { recursive: true });
  symlinkSync(join(home, ".config/opencode/sub"), join(home, "proj/link"));
  mkdirSync(join(home, "other"), { recursive: true });
  symlinkSync(join(home, "other"), join(home, "proj/sub/lnk"));
  mkdirSync(join(home, "work/repo/packages/a"), { recursive: true });
  const starts = {
    sub: join(home, "proj/sub"),
    link: join(home, "proj/link"),
    lnk: join(home, "proj/sub/lnk"),
    package: join(home, "work/repo/packages/a"),
  };
  const roots = { proj: join(home, "proj"), repo: join(home, "work/repo") };
  const input = ROWS.map((row) => ({
    command: row.command.replaceAll("$HOME", home),
    start: row.start === "none" ? null : starts[row.start ?? "sub"],
    root: row.root === undefined ? undefined : roots[row.root],
    workdir: row.workdir,
  }));
  const env: Record<string, string> = {
    HOME: home,
    PATH: process.env.PATH ?? "",
  };
  const run = Bun.spawnSync({
    cmd: [process.execPath, RUNNER],
    stdin: new TextEncoder().encode(JSON.stringify(input)),
    env,
    timeout: 120_000,
    killSignal: "SIGKILL",
  });
  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  answers = JSON.parse(run.stdout.toString()) as boolean[];
});

afterAll(() => {
  if (home !== "") rmSync(home, { recursive: true, force: true });
});

describe("protected config, relative write targets", () => {
  test.each(ROWS.map((row, index) => [row.name, index] as const))(
    "%s",
    (_name, index) => {
      expect(answers[index]).toBe(ROWS[index]?.expected);
    },
  );
});
