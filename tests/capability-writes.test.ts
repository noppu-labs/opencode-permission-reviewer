import { describe, expect, test } from "bun:test";
import { collectWrites } from "../src/modules/analysis/capability/bash-analyzer.ts";
import { MAX_RECORDED_WRITES } from "../src/modules/analysis/capability/capability-facts.ts";
import { parseCommand } from "../src/modules/analysis/capability/command-parser.ts";

const START = "/h/u/proj/sub";

function writes(
  command: string,
  start = START,
): ReturnType<typeof collectWrites> {
  return collectWrites(parseCommand(command), start, start);
}
function targets(command: string): string[] {
  return writes(command).writes.map((w) => w.target);
}

describe("recorded write targets", () => {
  test("a target named after cd keeps the directory it runs in", () => {
    const found = writes("cd ../.. && echo x > opencode.json").writes;
    expect(found).toContainEqual({
      target: "opencode.json",
      where: { kind: "certain", directory: "/h/u" },
    });
  });

  test("a target after a command list keeps every candidate", () => {
    const found = writes("pushd ..; tee .opencode/x").writes.find(
      (w) => w.target === ".opencode/x",
    );
    expect(found?.where.kind).toBe("uncertain");
    if (found?.where.kind === "uncertain")
      expect(found.where.candidates).toEqual(
        expect.arrayContaining(["/h/u/proj"]),
      );
  });

  test.each([
    "cd - && echo > AGENTS.md",
    "cd && echo > AGENTS.md",
    'cd "$(git rev-parse --show-toplevel)" && echo > AGENTS.md',
    "sh -c 'cd .. && echo x > AGENTS.md'",
  ])("an untracked directory is recorded as unknown: %s", (command) => {
    const found = writes(command).writes.find((w) => w.target === "AGENTS.md");
    expect(found?.where.kind).toBe("unknown");
  });

  test("a write without a directory change records the start directory", () => {
    expect(writes("echo x > AGENTS.md").writes).toContainEqual({
      target: "AGENTS.md",
      where: { kind: "certain", directory: START },
    });
  });

  test("reads are not recorded", () => {
    expect(targets("cat opencode.json > /tmp/x")).toEqual(["/tmp/x"]);
    expect(targets("cp opencode.json /tmp/x")).not.toContain("opencode.json");
  });

  test("a move records its source as well", () => {
    expect(targets("mv a opencode.json")).toEqual(
      expect.arrayContaining(["a", "opencode.json"]),
    );
  });

  test.each([
    ["rm opencode.json", "opencode.json"],
    ["truncate -s0 AGENTS.md", "AGENTS.md"],
    ["sed -i s/a/b/ AGENTS.md", "AGENTS.md"],
    ["ln -s x opencode.json", "opencode.json"],
    ["cat > AGENTS.md <<EOF\nx\nEOF", "AGENTS.md"],
    ["curl -o AGENTS.md https://h/x", "AGENTS.md"],
    ["curl -sSLo AGENTS.md https://h/x", "AGENTS.md"],
    ["curl --output=opencode.json https://h/x", "opencode.json"],
    ["curl --output opencode.json https://h/x", "opencode.json"],
    ["wget -O opencode.json https://h/x", "opencode.json"],
    ["wget --output-document=AGENTS.md https://h/x", "AGENTS.md"],
    ["jq . a | sponge opencode.json", "opencode.json"],
    ["sponge -a AGENTS.md", "AGENTS.md"],
  ])("%s records the target", (command, name) => {
    expect(targets(command)).toContain(name);
  });

  test("stdout forms of the download tools record nothing", () => {
    expect(targets("wget -qO- https://h/x")).toEqual([]);
    expect(targets("curl -o - https://h/x")).not.toContain("-");
    expect(targets("curl https://h/x")).toEqual([]);
  });

  test.each([
    ["cp a/AGENTS.md .", "./AGENTS.md"],
    ["cp a/AGENTS.md ../", "../AGENTS.md"],
    ["mv a/AGENTS.md .", "./AGENTS.md"],
    ["ln -s /x/AGENTS.md .", "./AGENTS.md"],
    ["ln -s a/AGENTS.md", "./AGENTS.md"],
    ["ln -s /x/AGENTS.md ~/", "~/AGENTS.md"],
    ["cp --target-directory=.. a/AGENTS.md", "../AGENTS.md"],
    ["cp -t ../.. a/x AGENTS.md", "../../AGENTS.md"],
    ["install -m644 a/opencode.json .", "./opencode.json"],
    ["install -t .. a/opencode.json", "../opencode.json"],
  ])("a directory destination: %s", (command, expected) => {
    expect(targets(command)).toContain(expected);
  });

  test("a destination that may be a directory also names the source under it", () => {
    expect(targets("cp a/AGENTS.md /h/u")).toEqual(["/h/u", "/h/u/AGENTS.md"]);
  });

  test("the same target is recorded once per directory", () => {
    const found = writes("touch f1 f1 f1").writes.filter(
      (w) => w.target === "f1",
    );
    expect(found).toHaveLength(1);
  });

  test("past the cap the list stops and the overflow flag is set", () => {
    const names = Array.from(
      { length: MAX_RECORDED_WRITES + 500 },
      (_, i) => `f${i}`,
    );
    const result = writes(`touch ${names.join(" ")}`);
    expect(result.overflow).toBe(true);
    expect(result.writes.length).toBe(MAX_RECORDED_WRITES);
  });

  test("many operands that repeat do not overflow", () => {
    const names = Array.from({ length: 1500 }, (_, i) => `f${i % 100}`);
    expect(writes(`touch ${names.join(" ")}`).overflow).toBe(false);
  });
});
