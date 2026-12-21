import { describe, expect, test } from "bun:test";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import { collectWrites } from "../src/modules/analysis/capability/bash-analyzer.ts";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";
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
