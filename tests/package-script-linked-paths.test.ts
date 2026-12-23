import { describe, expect, test } from "bun:test";
import { rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { ScriptRecord } from "../src/modules/evidence/package-script/package-script-records.ts";
import { useLinkedTree } from "./linked-path-fixtures.ts";
import { PREFIX, packageEvidence } from "./package-script-fixtures.ts";

const tree = useLinkedTree();

type PackageRecord = Pick<
  ScriptRecord,
  "directory" | "manifest" | "command" | "status" | "reason" | "referencedCode"
>;

function writeManifest(folder: string, run: string): Promise<number> {
  return Bun.write(
    join(folder, "package.json"),
    JSON.stringify({ scripts: { run } }),
  );
}

async function record(command: string): Promise<PackageRecord | undefined> {
  const text = await packageEvidence(tree.root, command);
  const { records } = JSON.parse(text.slice(PREFIX.length)) as {
    records: PackageRecord[];
  };
  return records[0];
}

describe("package manifests through links", () => {
  test("the search climbs from the real directory", async () => {
    await writeManifest(tree.root, "bash p.sh");
    await writeManifest(join(tree.root, "deep"), "bash p.sh");
    const found = await record("cd link && npm run run");
    expect(found).toMatchObject({
      directory: join(tree.root, "deep"),
      manifest: join(tree.root, "deep/package.json"),
      status: "included",
    });
    expect(found?.referencedCode).toContain("echo DEEP");
  });

  test("a manifest above a folder below a link names its real directory", async () => {
    await writeManifest(join(tree.root, "deep"), "cd .. && bash p.sh");
    await symlink("deep", join(tree.root, "alias"));
    const found = await record("cd alias/er && npm run run");
    expect(found?.manifest).toBe(join(tree.root, "deep/package.json"));
    expect(found?.referencedCode).toContain("echo TOP");
  });

  test("a manifest in the linked folder keeps the folder's name", async () => {
    await writeManifest(join(tree.root, "deep/er"), "bash ../p.sh");
    const found = await record("cd link && npm run run");
    expect(found?.manifest).toBe(join(tree.root, "link/package.json"));
    expect(found?.referencedCode).toContain("echo DEEP");
  });

  test("a search that leaves the roots through a link is blocked", async () => {
    await writeManifest(tree.root, "bash p.sh");
    await writeManifest(tree.outside, "echo OUTSIDE_COMMAND");
    const found = await record("cd out && npm run run");
    expect(found).toMatchObject({
      manifest: join(tree.outside, "package.json"),
      status: "blocked",
      reason: "outside approved enrichment roots",
    });
    expect(JSON.stringify(found)).not.toMatch(/OUTSIDE_COMMAND|echo TOP/);
  });

  test.each(["mkdir -p new && cd new", "cd new/er", "cd p.sh/new"])(
    "%s climbs from the nearest existing folder under its own path",
    async (enter) => {
      await writeManifest(tree.root, "bash p.sh");
      const found = await record(`${enter} && npm run run`);
      expect(found).toMatchObject({
        directory: tree.root,
        manifest: join(tree.root, "package.json"),
        status: "included",
      });
      expect(found?.referencedCode).toContain("echo TOP");
    },
  );

  test("a missing directory below a link climbs from the real folder", async () => {
    await writeManifest(tree.root, "bash p.sh");
    await writeManifest(join(tree.root, "deep"), "bash p.sh");
    const found = await record(
      "mkdir -p link/new && cd link/new && npm run run",
    );
    expect(found?.manifest).toBe(join(tree.root, "deep/package.json"));
    expect(found?.referencedCode).toContain("echo DEEP");
  });

  test("a link to nothing has no known real path", async () => {
    await writeManifest(tree.root, "bash p.sh");
    await symlink("nowhere", join(tree.root, "dangling"));
    const found = await record("cd dangling && npm run run");
    expect(found).toMatchObject({
      manifest: join(tree.root, "dangling/package.json"),
      status: "unavailable",
      reason: "the real path of the working directory is not known",
    });
    expect(found?.command).toBeUndefined();
  });

  test("cd works on the text of the path, and an ordinary search is unchanged", async () => {
    await writeManifest(tree.root, "bash p.sh");
    for (const command of [
      "cd link/.. && npm run run",
      "cd link && cd .. && npm run run",
      "cd plain && npm run run",
    ])
      expect(await record(command)).toMatchObject({
        directory: tree.root,
        manifest: join(tree.root, "package.json"),
        command: "bash p.sh",
      });
  });

  test("a session directory reached through a link keeps the path as given", async () => {
    const alias = `${tree.outside}/session`;
    await symlink(tree.root, alias);
    await writeManifest(tree.root, "bash p.sh");
    const text = await packageEvidence(alias, "cd plain && npm run run");
    expect(text).toContain(`"manifest": "${alias}/package.json"`);
    expect(text).toContain("echo TOP");
    await rm(alias);
  });
});
