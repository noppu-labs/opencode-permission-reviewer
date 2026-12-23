import { describe, expect, test } from "bun:test";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import {
  analyzeCapability,
  collectWrites,
} from "../src/modules/analysis/capability/bash-analyzer.ts";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
import type { CapabilityAssessment } from "../src/modules/analysis/capability/models/capability-types.ts";
import { SESSION_LOADED_ENTRIES } from "../src/modules/review/services/protected-config-entries.ts";
import {
  relativeWritesReach,
  writesReach,
} from "../src/modules/review/services/protected-config-writes.ts";
import { reviewerLocationTargets } from "../src/modules/review/services/reviewer-location-targets.ts";

const START = "/h/u/proj/sub";
const TARGETS: string[] = [
  ...reviewerLocationTargets("/h/u"),
  "/h/u/.config/opencode",
];

function reaches(command: string, start = START): boolean {
  const { writes, overflow } = collectWrites(
    parseCommand(command),
    start,
    start,
  );
  return writesReach(writes, TARGETS, SESSION_LOADED_ENTRIES, overflow);
}

const UP = "cd ../.. && ";

describe("writes named after a directory change", () => {
  test.each([
    `${UP}echo x > opencode.json`,
    `${UP}printf y > AGENTS.md`,
    `${UP}tee .opencode/x`,
    "pushd ../..; tee .opencode/x",
    `${UP}rm opencode.json`,
    `${UP}mv a opencode.jsonc`,
    `${UP}ln -s a CLAUDE.md`,
    `${UP}cp a CONTEXT.md`,
    `${UP}truncate -s0 AGENTS.md`,
    `${UP}sed -i s/a/b/ AGENTS.md`,
    "cd /h/u && echo x > AGENTS.md",
    "cd /h/u/.local/share/opencode && echo x > opencode.json",
    `${UP}echo x > OpenCode.JSON`,
    `${UP}echo x > AGENTS.m?`,
    `${UP}echo x > open*.json`,
    `${UP}echo x > .OPENCODE/x`,
    `${UP}echo x > {AGENTS,CLAUDE}.md`,
    "cd .. || cd ../..; echo > AGENTS.md",
    `${UP}cat > AGENTS.md <<EOF\nx\nEOF`,
    "cd - && echo > AGENTS.md",
    "cd && echo > AGENTS.md",
    'cd "$(git rev-parse --show-toplevel)" && echo > opencode.json',
    "CDPATH=/h cd u && echo > AGENTS.md",
    "sh -c 'cd .. && echo x > opencode.json'",
    'bash -c "cd ../.. && printf y > AGENTS.md"',
    "env -C .. tee AGENTS.md",
    `${UP}curl -o AGENTS.md https://h/x`,
    `${UP}wget -O opencode.json https://h/x`,
    `${UP}jq . a | sponge opencode.json`,
    `${UP}cp a/AGENTS.md .`,
    `${UP}mv a/AGENTS.md .`,
    `${UP}ln -s /x/AGENTS.md .`,
    `${UP}cp -t . a/AGENTS.md`,
    `${UP}cp --target-directory=. a/AGENTS.md`,
    "cd .. && cp -t .. a/AGENTS.md",
    "ln -s /x/CLAUDE.md /h/u/",
    "cp /x/AGENTS.md /h/u",
    `${UP}install -m644 a/opencode.json .`,
  ])("routed: %s", (command) => {
    expect(reaches(command)).toBe(true);
  });

  test.each([
    "cd ~/.c*/ && echo x > tui.json",
    "cd ~/.c*/ && echo x > config.json",
    "cd ~/.c*/ && echo x > plugin/a.js",
  ])(
    "an unknown directory matches session-loaded names only: %s",
    (command) => {
      expect(reaches(command)).toBe(false);
    },
  );

  test.each([
    "coproc rm '{' -rf /",
    'coproc rm "(" -rf /',
    "coproc rm \\{ -rf /",
    "find /tmp ')' / -delete",
    "rm '[' ']'",
    "rm 'a{b'",
  ])(
    "a word with no pattern meaning does not route at an ancestor: %s",
    (command) => {
      expect(reaches(command, "/h/u")).toBe(false);
    },
  );

  test("a brace group and a glob still route at an ancestor", () => {
    expect(reaches("echo x > {AGENTS,CLAUDE}.md", "/h/u")).toBe(true);
    expect(reaches("find * -delete", "/h/u")).toBe(true);
    expect(reaches("rm -rf *", "/h/u")).toBe(true);
    expect(reaches("touch *.md", "/h/u")).toBe(true);
  });

  test("a known ancestor of the config directory reaches its entries", () => {
    expect(reaches("cd /h/u/.config/opencode && echo x > tui.json")).toBe(true);
    expect(reaches("cd /h/u/.config && echo x > opencode/tui.json")).toBe(true);
    expect(reaches("cd /h/u/.config/opencode && echo x > plugins/a.js")).toBe(
      true,
    );
  });

  test("a session that starts at an ancestor", () => {
    expect(reaches("echo x > AGENTS.md", "/h/u")).toBe(true);
  });

  test.each([
    "cd .. && echo x > AGENTS.md",
    `${UP}cat opencode.json`,
    `${UP}cp opencode.json /tmp/x`,
    `${UP}echo x > notes.md`,
    `${UP}echo x > AGENTS.md.bak`,
    "echo x > AGENTS.md",
    "cd /tmp && echo x > opencode.json",
    "cd /h/u/proj && echo > .opencode/x",
    "(cd ../..); echo y > AGENTS.md",
    `${UP}echo x > sub/AGENTS.md`,
    'cd "$(mktemp -d)" && echo x > out.txt',
    `${UP}echo $x > $f`,
    `${UP}cp a/notes.md .`,
    `${UP}cp a/AGENTS.md b.md`,
    `${UP}curl -sS https://h/x`,
    `${UP}wget -qO- https://h/x`,
    "cd .. && git commit -m x",
    `${UP}tee -a out.log`,
  ])("not routed: %s", (command) => {
    expect(reaches(command)).toBe(false);
  });

  test("a subshell's directory change does not apply to what follows", () => {
    expect(reaches("(cd ../.. && echo > AGENTS.md); echo y > notes.md")).toBe(
      true,
    );
    expect(reaches("(cd ..); echo y > AGENTS.md")).toBe(false);
  });

  test("an overflowed list counts as reaching", () => {
    expect(writesReach([], TARGETS, SESSION_LOADED_ENTRIES, true)).toBe(true);
    expect(writesReach([], TARGETS, SESSION_LOADED_ENTRIES)).toBe(false);
  });

  test("more full checks than the budget route unchecked", () => {
    const where = { kind: "certain" as const, directory: START };
    const globs = (n: number): { target: string; where: typeof where }[] =>
      Array.from({ length: n }, (_, i) => ({ target: `zz${i}*x`, where }));
    expect(writesReach(globs(100), TARGETS, SESSION_LOADED_ENTRIES)).toBe(
      false,
    );
    expect(writesReach(globs(3500), TARGETS, SESSION_LOADED_ENTRIES)).toBe(
      true,
    );
  });

  test("a write the analysis recorded past its cap routes", () => {
    const names = Array.from({ length: 2100 }, (_, i) => `f${i}`).join(" ");
    expect(reaches(`${UP}touch ${names}`)).toBe(true);
  });
});

describe("git and patch commands that name the file they write", () => {
  test.each([
    `${UP}git restore AGENTS.md`,
    `${UP}git restore -s HEAD AGENTS.md`,
    `${UP}git restore -sHEAD -- AGENTS.md`,
    `${UP}git restore --source HEAD~1 AGENTS.md`,
    `${UP}git restore --staged --worktree AGENTS.md`,
    `${UP}git restore -SW AGENTS.md`,
    `${UP}git restore AGENTS.md --staged -W`,
    `${UP}git restore -s --staged AGENTS.md`,
    `${UP}git restore -- AGENTS.md --staged`,
    `${UP}git restore notes.md .opencode/x`,
    `${UP}git restore '*.md'`,
    `${UP}git restore ':(glob)*.md'`,
    `${UP}git restore ':(icase)agents.md'`,
    `${UP}git restore ':(literal)AGENTS.md'`,
    `${UP}git checkout AGENTS.md`,
    `${UP}git checkout -- AGENTS.md`,
    `${UP}git checkout main -- AGENTS.md`,
    `${UP}git checkout HEAD AGENTS.md`,
    `${UP}git checkout --ours AGENTS.md`,
    `${UP}git checkout --conflict merge AGENTS.md`,
    `${UP}git checkout AGENTS.md -f`,
    `${UP}git rm AGENTS.md`,
    `${UP}git rm -r .opencode`,
    `${UP}git rm --cached --no-cached AGENTS.md`,
    `${UP}git rm -- AGENTS.md -n`,
    `${UP}git mv a AGENTS.md`,
    `${UP}git mv AGENTS.md b`,
    `${UP}git mv a/AGENTS.md .`,
    `${UP}git mv -k a.md a/CLAUDE.md ./`,
    `${UP}git mv x.md .opencode/`,
    "git restore ../../AGENTS.md",
    "git checkout HEAD ../../AGENTS.md",
    "git restore /h/u/AGENTS.md",
    "git -C ../.. restore AGENTS.md",
    "git -C .. -C .. checkout -- AGENTS.md",
    "git -C /h/u -c core.pager=cat rm AGENTS.md",
    `cd / && git -C "$DIR" restore AGENTS.md`,
    "git --git-dir=/x/.git --work-tree=/h/u restore AGENTS.md",
    "git restore :/AGENTS.md",
    "git restore ':/:AGENTS.md'",
    "git restore ':(top)AGENTS.md'",
    "git restore ':(icase,top)agents.md'",
    "git checkout -- :/.opencode/x",
    "git rm ':(top)opencode.json'",
    `${UP}sudo git restore AGENTS.md`,
    `${UP}env A=b git checkout -- AGENTS.md`,
    "sh -c 'cd ../.. && git restore AGENTS.md'",
    `${UP}sh -c 'git rm AGENTS.md'`,
    "sh -c 'git -C ../.. mv a AGENTS.md'",
    `${UP}patch AGENTS.md p.diff`,
    `${UP}patch AGENTS.md < p.diff`,
    `${UP}gpatch AGENTS.md p.diff`,
    `${UP}patch -- AGENTS.md p.diff`,
    `${UP}patch -o AGENTS.md a p.diff`,
    `${UP}patch -oAGENTS.md a p.diff`,
    `${UP}patch -sNo AGENTS.md a p.diff`,
    `${UP}patch --output=AGENTS.md a p.diff`,
    `${UP}patch --out AGENTS.md a p.diff`,
    `${UP}patch -r AGENTS.md a p.diff`,
    `${UP}patch --reject-file=AGENTS.md a p.diff`,
    `${UP}patch -p1 -i p.diff AGENTS.md`,
    `${UP}patch AGENTS.md -i p.diff`,
    `${UP}patch -p 1 -F 3 -V none -z .bak -x 1 -g 0 AGENTS.md p.diff`,
    `${UP}patch -B bak/ -Y b_ -D SYM AGENTS.md p.diff`,
    `${UP}patch --strip 1 --fuzz 3 --version-control none AGENTS.md p.diff`,
    `${UP}patch --suffix .bak --debug 1 --get 0 --ifdef SYM AGENTS.md p.diff`,
    `${UP}patch --prefix bak/ --basename-prefix b_ --input p.diff AGENTS.md`,
    `${UP}patch --quoting-style shell --read-only warn AGENTS.md p.diff`,
    `${UP}patch --reject-format unified --merge AGENTS.md p.diff`,
    `${UP}patch --merge=diff3 AGENTS.md p.diff`,
    "patch -d ../.. AGENTS.md p.diff",
    "patch -d../.. AGENTS.md p.diff",
    "patch -d .. -d .. AGENTS.md p.diff",
    "patch --directory=../.. AGENTS.md p.diff",
    "patch --dir ../.. -o AGENTS.md a p.diff",
    `patch -d "$DIR" AGENTS.md p.diff`,
    `cd "$DIR" && patch -d ../a -d .. AGENTS.md p.diff`,
    "patch ../../AGENTS.md p.diff",
    `${UP}patch -b.orig AGENTS.md p.diff`,
    `${UP}patch -b.old AGENTS.md p.diff`,
    `${UP}patch -bC AGENTS.md p.diff`,
    `${UP}patch -bo AGENTS.md p.diff`,
    `${UP}patch -b AGENTS.md p.diff`,
    "patch -d /tmp /h/u/AGENTS.md p.diff",
    `${UP}sudo patch AGENTS.md p.diff`,
    `${UP}env A=b patch AGENTS.md p.diff`,
    "sh -c 'cd ../.. && patch AGENTS.md p.diff'",
    `${UP}sh -c 'patch AGENTS.md p.diff'`,
  ])("routed: %s", (command) => {
    expect(reaches(command)).toBe(true);
  });

  // The second command of each pair differs only in what keeps the first unrouted.
  test.each([
    [`${UP}git restore --staged AGENTS.md`, `${UP}git restore AGENTS.md`],
    [`${UP}git restore AGENTS.md -S`, `${UP}git restore AGENTS.md -W`],
    [`${UP}git restore --st AGENTS.md`, `${UP}git restore --so x AGENTS.md`],
    [`${UP}git restore -s AGENTS.md x`, `${UP}git restore -s x AGENTS.md`],
    [
      `${UP}git restore --pathspec-from-file AGENTS.md`,
      `${UP}git restore -q AGENTS.md`,
    ],
    [`${UP}git restore ':!AGENTS.md'`, `${UP}git restore ':(top)AGENTS.md'`],
    [`${UP}git restore ':^AGENTS.md'`, `${UP}git restore ':/AGENTS.md'`],
    [
      `${UP}git restore ':(exclude,top)AGENTS.md'`,
      `${UP}git restore ':(icase,top)AGENTS.md'`,
    ],
    [
      `${UP}git restore ':(literal)AGENTS.m?'`,
      `${UP}git restore ':(glob)AGENTS.m?'`,
    ],
    ["git restore ':(top)*.md'", "git restore ':(top)AGENTS.md'"],
    ["git restore :/sub/AGENTS.md", "git restore :/AGENTS.md"],
    [`${UP}git rm --cached AGENTS.md`, `${UP}git rm -f AGENTS.md`],
    [`${UP}git rm -rn AGENTS.md`, `${UP}git rm -rf AGENTS.md`],
    [`${UP}git rm --dry-run AGENTS.md`, `${UP}git rm --quiet AGENTS.md`],
    [`${UP}git mv -n a AGENTS.md`, `${UP}git mv -v a AGENTS.md`],
    [`${UP}git mv '*.md' b`, `${UP}git mv *.md b`],
    [`${UP}git mv ':/AGENTS.md' b`, `${UP}git mv AGENTS.md b`],
    [`${UP}git checkout main`, `${UP}git checkout AGENTS.md`],
    [`${UP}git checkout AGENTS.md -- x`, `${UP}git checkout x -- AGENTS.md`],
    [`${UP}git checkout -b AGENTS.md`, `${UP}git checkout -f AGENTS.md`],
    [
      `${UP}git checkout --orphan x AGENTS.md`,
      `${UP}git checkout --theirs x AGENTS.md`,
    ],
    [`${UP}git diff AGENTS.md`, `${UP}git restore AGENTS.md`],
    [`${UP}git add AGENTS.md`, `${UP}git rm AGENTS.md`],
    ["git -C .. restore AGENTS.md", "git -C ../.. restore AGENTS.md"],
    ["git restore AGENTS.md", `${UP}git restore AGENTS.md`],
    ["git checkout -- '*.md'", `${UP}git checkout -- '*.md'`],
    ["git mv a/AGENTS.md .", "git mv a/AGENTS.md ../.."],
    ["cd .. && git rm opencode.json", `${UP}git rm opencode.json`],
    [`${UP}patch --dry-run AGENTS.md p`, `${UP}patch --force AGENTS.md p`],
    [`${UP}patch AGENTS.md p --dry-run`, `${UP}patch AGENTS.md p --silent`],
    [`${UP}patch -sC AGENTS.md p`, `${UP}patch -sbC AGENTS.md p`],
    [`${UP}patch -bo out AGENTS.md p`, `${UP}patch -bo AGENTS.md x p`],
    [`${UP}patch -b.o out AGENTS.md`, `${UP}patch -b.o AGENTS.md p`],
    [`${UP}patch --check AGENTS.md p`, `${UP}patch --context AGENTS.md p`],
    [`${UP}patch -o out AGENTS.md p`, `${UP}patch -i p AGENTS.md`],
    [`${UP}patch notes.md AGENTS.md`, `${UP}patch AGENTS.md notes.md`],
    [`${UP}patch -i AGENTS.md notes.md`, `${UP}patch -r AGENTS.md notes.md`],
    ["patch AGENTS.md p.diff", `${UP}patch AGENTS.md p.diff`],
    ["patch -d .. AGENTS.md p.diff", "patch -d ../.. AGENTS.md p.diff"],
    [`${UP}patch -d a AGENTS.md p`, `${UP}patch -d a -d .. AGENTS.md p`],
  ])("not routed: %s", (command, routed) => {
    expect(reaches(command)).toBe(false);
    expect(reaches(routed)).toBe(true);
  });

  test.each([
    `${UP}git checkout .`,
    `${UP}git restore :/`,
    `${UP}git restore ':!x'`,
    `${UP}git restore --pathspec-from-file=list`,
    `${UP}patch -p1 < p.diff`,
    `${UP}git apply p.diff`,
    `${UP}find . -exec git restore AGENTS.md +`,
  ])("the file is not named, or not seen: %s", (command) => {
    expect(reaches(command)).toBe(false);
  });

  test.each([
    "git restore AGENTS.md",
    `${UP}git checkout main -- AGENTS.md`,
    "git mv AGENTS.md /etc/AGENTS.md",
    "git restore :/AGENTS.md",
    `${UP}patch AGENTS.md p.diff`,
    "patch -o /etc/x a p.diff",
  ])("the capability facts do not depend on the named file: %s", (command) => {
    const facts = (text: string): CapabilityAssessment =>
      analyzeCapability(parseCommand(text), START, START);
    expect(facts(command)).toEqual(
      facts(command.replaceAll(/\S*AGENTS\.md|\/etc\/x/g, "notes")),
    );
  });
});

describe("pathspec escapes, negated options and what moves the work tree", () => {
  test.each([
    `${UP}git restore 'AGENTS\\.md'`,
    `${UP}git restore "AGENTS\\.md"`,
    `${UP}git checkout HEAD~1 -- 'AGENTS\\.md'`,
    `${UP}git rm -rqf '\\AGENTS.md'`,
    `${UP}git restore '\\A*.md'`,
    `${UP}git restore ':(glob)AGENTS\\.md'`,
    `${UP}git restore ':(attr:literal)AGENTS*.md'`,
    `${UP}git restore ':(attr:a=x\\,literal)AGENTS*.md'`,
    `${UP}git mv -f a/AGENTS.md ''`,
    "git -C ../.. mv -f a/AGENTS.md ''",
    "git -C -x/.. -C ../.. restore AGENTS.md",
    "git restore ':/AGENTS\\.md'",
    `${UP}git --literal-pathspecs --no-literal-pathspecs restore 'AGENTS\\.md'`,
    `${UP}git --literal-pathspecs restore AGENTS.md`,
    `${UP}git checkout -d --no-detach AGENTS.md`,
    `${UP}git checkout --det --no-d AGENTS.md`,
    `${UP}git checkout --orphan x --no-orphan -- AGENTS.md`,
    `${UP}git checkout --orphan x --no-or AGENTS.md`,
    `${UP}git rm -rf --ignore-unmatch --end-of-options --cached AGENTS.md`,
    `${UP}git restore --end-of-options AGENTS.md --staged`,
    `${UP}git checkout --end-of-options main -- AGENTS.md`,
    `${UP}git checkout --end-of-options AGENTS.md`,
    `${UP}git mv --end-of-options AGENTS.md -n`,
    "GIT_WORK_TREE=/h/u git restore AGENTS.md",
    "GIT_DIR=/h/u/.git git restore AGENTS.md",
    "env GIT_WORK_TREE=/h/u git restore AGENTS.md",
    "sudo env GIT_WORK_TREE=/h/u git restore AGENTS.md",
    "env -S 'GIT_WORK_TREE=/h/u git restore AGENTS.md'",
    "sh -c 'GIT_WORK_TREE=/h/u git restore AGENTS.md'",
    "GIT_WORK_TREE=/h/u sh -c 'git restore AGENTS.md'",
    "if GIT_WORK_TREE=/h/u git restore AGENTS.md; then ls; fi",
    "GIT_WORK_TREE=$(dirname $PWD) git restore AGENTS.md",
    "export GIT_WORK_TREE=/h/u; git restore AGENTS.md",
    "GIT_WORK_TREE=/h/u; export GIT_WORK_TREE; git restore AGENTS.md",
    "declare -x GIT_DIR=/h/u/.git && git add x && git rm AGENTS.md",
    "{ export GIT_WORK_TREE=/h/u; git restore AGENTS.md; }",
    `eval "export GIT_WORK_TREE=/h/u"; git restore AGENTS.md`,
    "git --work-tree=/h/u restore AGENTS.md",
    "git --work-tree /h/u -c a.b=c restore AGENTS.md",
    "git -c core.worktree=/h/u restore AGENTS.md",
    "git -c Core.WorkTree=/h/u restore AGENTS.md",
    "git --config-env=core.worktree=WT restore AGENTS.md",
    "git --config-env core.worktree=WT restore AGENTS.md",
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.worktree GIT_CONFIG_VALUE_0=/h/u git restore AGENTS.md",
    "git config core.worktree /h/u && git restore AGENTS.md",
    "echo $GIT_DIR; git restore AGENTS.md",
    "git -C ../.. -c url.x.insteadOf=y checkout AGENTS.md",
    `${UP}GIT_INDEX_FILE=/tmp/i git restore AGENTS.md`,
    `cd "$X" && git -c remote.x.url=y checkout AGENTS.md`,
  ])("routed: %s", (command) => {
    expect(reaches(command)).toBe(true);
  });

  test.each([
    [`${UP}git restore '\\*.md'`, `${UP}git restore '*.md'`],
    [`${UP}git restore '\\\\AGENTS.md'`, `${UP}git restore '\\AGENTS.md'`],
    [
      `${UP}git restore ':(literal)AGENTS\\.md'`,
      `${UP}git restore ':(glob)AGENTS\\.md'`,
    ],
    [
      `${UP}git --literal-pathspecs restore 'AGENTS\\.md'`,
      `${UP}git restore 'AGENTS\\.md'`,
    ],
    [
      `${UP}git --literal-pathspecs restore '*.md'`,
      `${UP}git --glob-pathspecs restore '*.md'`,
    ],
    [
      "git --literal-pathspecs restore :/AGENTS.md",
      "git --icase-pathspecs restore :/AGENTS.md",
    ],
    [`${UP}git mv 'AGENTS\\.md' b`, `${UP}git mv AGENTS.md b`],
    [
      `${UP}git checkout --no-detach -d AGENTS.md`,
      `${UP}git checkout -d --no-detach AGENTS.md`,
    ],
    [
      `${UP}git checkout --no-orphan --orphan x AGENTS.md`,
      `${UP}git checkout --orphan x --no-orphan AGENTS.md`,
    ],
    [
      `${UP}git rm --cached --end-of-options AGENTS.md`,
      `${UP}git rm --end-of-options --cached AGENTS.md`,
    ],
    [
      `${UP}git checkout --end-of-options AGENTS.md -- x`,
      `${UP}git checkout --end-of-options x -- AGENTS.md`,
    ],
    ...[
      "git commit -m 'explain GIT_DIR' && git checkout AGENTS.md",
      "git commit -m 'explain core.worktree' && git checkout AGENTS.md",
      "GIT_INDEX_FILE=/tmp/i git add x; git checkout AGENTS.md",
      "GIT_DIR=/x git add y; git checkout AGENTS.md",
      "if GIT_DIR=/x git add y; then git checkout AGENTS.md; fi",
      "GIT_CONFIG_GLOBAL=/dev/null git restore AGENTS.md",
      "export GIT_CONFIG_NOSYSTEM=1; git restore AGENTS.md",
      "git -c url.x.insteadOf=y checkout AGENTS.md",
      "git -c remote.x.url=y checkout AGENTS.md",
      "git --config-env=http.extraHeader=H checkout AGENTS.md",
      "git -c color.ui=[x] restore AGENTS.md",
    ].map((command): [string, string] => [command, `${UP}${command}`]),
  ])("not routed: %s", (command, routed) => {
    expect(reaches(command)).toBe(false);
    expect(reaches(routed)).toBe(true);
  });
});

describe("saved work trees, shell globs and variable names", () => {
  test.each([
    "cd ../.. && git --literal-pathspecs restore AGENT*.md",
    "cd ../.. && git --literal-pathspecs restore AGENT[S].md",
    "cd ../.. && git --literal-pathspecs restore A?ENTS.md",
    "git -C ../.. --literal-pathspecs checkout HEAD~1 -- {AGENTS,CLAUDE}.md",
    "git -C ../.. checkout HEAD~1 -- ':(literal)'{AGENTS,CLAUDE}.md",
    "git restore ':(top,literal)'{AGENTS,CLAUDE}.md",
    "GIT_DIR=.git git config core.worktree ~; git restore -s HEAD AGENTS.md",
    "GIT_WORK_TREE=x git config core.worktree ~ && git restore AGENTS.md",
    "GIT_DIR=.git GIT_WORK_TREE=~ git init -q && git checkout HEAD -- AGENTS.md",
    "GIT_DIR=.git GIT_WORK_TREE=~ git init-db && git restore AGENTS.md",
    "git --git-dir=.git --work-tree=~ init -q && git restore AGENTS.md",
    "git --git-dir=.git --work-tree=~ init -q && GIT_CONFIG_GLOBAL=/dev/null git restore AGENTS.md",
    "sudo git --git-dir .git --work-tree ~ init -q && git restore AGENTS.md",
    "sh -c 'git --git-dir=.git --work-tree=~ init -q; git restore AGENTS.md'",
    "GIT_WORK_TREE=/h/u/n git clone u x && git restore AGENTS.md",
    "git config Core.WorkTree /h/u && git restore AGENTS.md",
    "git $OPTIONS config core.worktree /h/u && git restore AGENTS.md",
    "env -SGIT_WORK_TREE=$HOME git restore AGENTS.md",
    "printf 'A=1\\nGIT_WORK_TREE=%s\\n' \"$HOME\" > .env && export $(cat .env) && git restore AGENTS.md",
    "export MY_GIT_DIR=/x; git checkout AGENTS.md",
    "git rebase --exec 'GIT_DIR=.git git config core.worktree ~' x; git restore AGENTS.md",
    "git submodule foreach 'git config core.worktree ~'; git restore AGENTS.md",
    "git bisect run git config core.worktree ~; git restore AGENTS.md",
    "git filter-branch --tree-filter 'git config core.worktree ~'; git restore AGENTS.md",
    "git submodule foreach 'git --git-dir=.git --work-tree=~ init'; git restore AGENTS.md",
  ])("routed: %s", (command) => {
    expect(reaches(command)).toBe(true);
  });

  test.each([
    [
      "cd ../.. && git --literal-pathspecs restore 'AGENT*.md'",
      "cd ../.. && git --literal-pathspecs restore 'AGENT'*.md",
    ],
    [
      "cd ../.. && git --literal-pathspecs restore 'AGENT[S].md'",
      "cd ../.. && git --literal-pathspecs restore AGENT[S].md",
    ],
    [
      "git restore ':(top,literal)'AGENT*.md",
      "git restore ':(top,literal)'AGENTS.md",
    ],
    [
      "cd ../.. && git restore ':(literal){AGENTS,CLAUDE}.md'",
      "cd ../.. && git restore ':(literal)'{AGENTS,CLAUDE}.md",
    ],
    ...[
      "GIT_DIR=.git GIT_WORK_TREE=~ git add x && git checkout AGENTS.md",
      "git --git-dir=.git --work-tree=~ add x && git checkout AGENTS.md",
      "git config user.name x && git checkout AGENTS.md",
      "git init -q && git checkout AGENTS.md",
      "git_dir=$(git rev-parse --git-dir); git checkout AGENTS.md",
      "x=$(git rev-parse --git-common-dir); git checkout AGENTS.md",
      "pytest tests/test_git_dir.py; git restore CLAUDE.md",
      "rm src/git_directory.py && git checkout HEAD -- AGENTS.md",
      "export GIT_DIRTY=1; git checkout AGENTS.md",
    ].map((command): [string, string] => [
      command,
      `export GIT_WORK_TREE=/h/u; ${command}`,
    ]),
  ])("not routed: %s", (command, routed) => {
    expect(reaches(command)).toBe(false);
    expect(reaches(routed)).toBe(true);
  });
});

function request(command: string): PermissionRequest {
  return {
    permission: "bash",
    patterns: [command],
    always: [],
    metadata: { command },
  } as unknown as PermissionRequest;
}

describe("relativeWritesReach", () => {
  test("routes a write after a directory change", () => {
    expect(
      relativeWritesReach(request(`${UP}echo x > AGENTS.md`), TARGETS, [START]),
    ).toBe(true);
  });

  test("with no directories the start is unknown and a bare entry name routes", () => {
    const names = (c: string): boolean =>
      relativeWritesReach(request(c), TARGETS, []);
    expect(names("echo x > opencode.json")).toBe(true);
    expect(names("echo x > notes.md")).toBe(false);
  });

  test("git and patch names are tried only from where the command starts", () => {
    const from = (
      command: string,
      directories: string[],
      workdir?: string,
    ): boolean => {
      const asked = request(command);
      const metadata = { ...asked.metadata, workdir };
      return relativeWritesReach({ ...asked, metadata }, TARGETS, directories);
    };
    const both = ["/h/u/a/b/c", "/h/u/a"];
    expect(from("git -C .. restore AGENTS.md", both)).toBe(false);
    expect(from("rm ../AGENTS.md", both)).toBe(true);
    expect(from("git -C ../../.. restore AGENTS.md", both)).toBe(true);
    expect(from("git restore AGENTS.md", both, "/h/u")).toBe(true);
    expect(from("git restore AGENTS.md", ["/h/u"], "/h/u/a")).toBe(false);
    // Where the command starts is not known, so every directory counts.
    expect(from("git restore AGENTS.md", ["a", "/h/u"])).toBe(true);
    expect(from("git restore AGENTS.md", [], "/h/u")).toBe(true);
  });

  test("a request that is not bash is left alone", () => {
    const other = { ...request("x"), permission: "edit" } as PermissionRequest;
    expect(relativeWritesReach(other, TARGETS, [START])).toBe(false);
  });

  test("an analysis error routes", () => {
    const throwing = (): never => {
      throw new Error("analysis failed");
    };
    expect(
      relativeWritesReach(
        request("echo x > notes.md"),
        TARGETS,
        [START],
        undefined,
        throwing,
      ),
    ).toBe(true);
  });
});
