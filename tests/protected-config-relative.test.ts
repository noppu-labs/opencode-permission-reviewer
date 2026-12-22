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

interface Row {
  name: string;
  command: string;
  expected: boolean;
  start?: "sub" | "link" | "lnk" | "none";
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
  routed("echo x > AGENTS.md", { workdir: "../.." }),
  routed("echo x > tui.json", { start: "link" }),
  routed("cd .. && echo x > tui.json", { start: "link" }),
  routed("cd .. && echo x > AGENTS.md", { start: "lnk" }),
  routed("(cd .. && echo x > opencode.json)", { start: "lnk" }),
  routed("pushd ..; echo x > AGENTS.md", { start: "lnk" }),
  left("echo x > notes.md", { start: "lnk" }),
  routed("echo x > opencode.json", { start: "none" }),
  // Not named by an earlier-directory check; the existing rules own these.
  routed("cd ~/.config/opencode && cat tui.json"),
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
  const starts = {
    sub: join(home, "proj/sub"),
    link: join(home, "proj/link"),
    lnk: join(home, "proj/sub/lnk"),
  };
  const input = ROWS.map((row) => ({
    command: row.command.replaceAll("$HOME", home),
    start: row.start === "none" ? null : starts[row.start ?? "sub"],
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
