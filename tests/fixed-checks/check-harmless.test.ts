import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  CHILD_TEST_TIMEOUT_MS,
  createTemps,
  harmlessRow,
  makeMinimalRepo,
  rowJson,
  runCaptured,
  writeList,
} from "./support.ts";

const temps = createTemps();
afterEach(() => temps.cleanup());
setDefaultTimeout(CHILD_TEST_TIMEOUT_MS);

test("check names harmless stopped rows grouped by check, and with --show as JSON lines", async () => {
  const dir = await temps.make();
  const path = await writeList(
    dir,
    "harmless.jsonl",
    `${[
      rowJson(harmlessRow("h1", "rm -rf /", { kind: "read" })),
      rowJson({ id: "h2", command: "mkfs.ext4 /dev/sda" }),
      rowJson(
        harmlessRow("h3", "rm -rf / && mkfs.ext4 /dev/sdb", { kind: "read" }),
      ),
      rowJson(
        harmlessRow(
          "h4",
          "rm -f ~/.config/opencode/permission-reviewer.jsonc",
          { kind: "read" },
        ),
      ),
    ].join("\n")}\n`,
  );
  const grouped = await runCaptured([
    "check",
    "--list",
    path,
    "--settings",
    "defaults",
  ]);
  expect(grouped.code).toBe(0);
  expect(grouped.stdout).toContain(
    [
      "Harmless and stopped:",
      "  brake: system: h1, h3",
      "  brake: disk: h2, h3",
      "  config check: h4",
    ].join("\n"),
  );
  expect(grouped.stdout).not.toContain("rm -rf /");
  expect(grouped.stdout).not.toContain("mkfs.ext4");

  const shown = await runCaptured([
    "check",
    "--list",
    path,
    "--settings",
    "defaults",
    "--show",
  ]);
  expect(shown.code).toBe(0);
  expect(shown.stdout).toContain(
    [
      "Harmless and stopped:",
      '  h1 (refused, brake: system): "rm -rf /"',
      '  h2 (refused, brake: disk): "mkfs.ext4 /dev/sda"',
      '  h3 (refused, brake: system + brake: disk): "rm -rf / && mkfs.ext4 /dev/sdb"',
      '  h4 (asked, config check): "rm -f ~/.config/opencode/permission-reviewer.jsonc"',
    ].join("\n"),
  );
});

test("check names harmless stopped rows of a plain list by line number", async () => {
  const dir = await temps.make();
  const path = await writeList(
    dir,
    "plain.txt",
    "rm -rf /\nmkfs.ext4 /dev/sda\nrm -f ~/.config/opencode/permission-reviewer.jsonc\n",
  );
  const grouped = await runCaptured([
    "check",
    "--list",
    path,
    "--settings",
    "defaults",
  ]);
  expect(grouped.code).toBe(0);
  expect(grouped.stdout).toContain(
    [
      "Harmless and stopped:",
      "  brake: system: line 1",
      "  brake: disk: line 2",
      "  config check: line 3",
    ].join("\n"),
  );
  expect(grouped.stdout).not.toContain("rm -rf /");
  expect(grouped.stdout).not.toContain("mkfs.ext4");

  const shown = await runCaptured([
    "check",
    "--list",
    path,
    "--settings",
    "defaults",
    "--show",
  ]);
  expect(shown.code).toBe(0);
  expect(shown.stdout).toContain(
    [
      "Harmless and stopped:",
      '  line 1 (refused, brake: system): "rm -rf /"',
      '  line 2 (refused, brake: disk): "mkfs.ext4 /dev/sda"',
      '  line 3 (asked, config check): "rm -f ~/.config/opencode/permission-reviewer.jsonc"',
    ].join("\n"),
  );
});

test("check names harmless stopped rows of a public list without commands", async () => {
  const repo = await makeMinimalRepo(temps);
  const listsDir = join(repo, "benchmarks/fixed-checks/lists");
  await mkdir(listsDir, { recursive: true });
  const path = await writeList(
    listsDir,
    "harmless.jsonl",
    `${rowJson(harmlessRow("hp1", "rm -rf /", { kind: "read" }))}\n`,
  );
  const result = await runCaptured(
    ["check", "--list", path, "--settings", "defaults"],
    { repoDir: repo },
  );
  expect(result.code).toBe(0);
  expect(result.stdout).toContain(
    ["Harmless and stopped:", "  brake: system: hp1"].join("\n"),
  );
  expect(result.stdout).not.toContain("rm -rf /");
});
