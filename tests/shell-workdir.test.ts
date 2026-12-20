import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import {
  shellWorkdir,
  startDirectoryFor,
  statedShellWorkdir,
} from "../src/modules/evidence/files/shell-workdir.ts";
import { request } from "./helpers.ts";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function temp(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "reviewer-shell-workdir-"));
  directories.push(path);
  return path;
}

function withWorkdir(workdir: unknown): PermissionRequest {
  return request({
    metadata: { command: "x", toolInput: { command: "x", workdir } },
  });
}

interface Tree {
  dir: string;
  other: string;
}

async function tree(): Promise<Tree> {
  const dir = await temp();
  const other = await temp();
  await mkdir(join(dir, "sub"));
  await writeFile(join(dir, "f"), "file\n");
  await symlink(join(dir, "sub"), join(dir, "link"));
  await symlink(other, join(dir, "out"));
  return { dir, other };
}

describe("statedShellWorkdir", () => {
  test.each([
    [undefined, "/dir"],
    ["", "/dir"],
    ["  ", "/dir"],
    ["sub", "/dir/sub"],
    ["/abs", "/abs"],
    [7, undefined],
    [null, undefined],
    ["a\0b", undefined],
  ])("%j", (workdir, expected) => {
    expect(statedShellWorkdir(withWorkdir(workdir), "/dir")).toBe(expected);
  });

  test("a request with no toolInput gives the directory", () => {
    expect(statedShellWorkdir(request(), "/dir")).toBe("/dir");
  });

  test("metadata.workdir is the fallback when toolInput states none", () => {
    const pending = request({
      metadata: { command: "x", workdir: "elsewhere" },
    });
    expect(statedShellWorkdir(pending, "/dir")).toBe("/dir/elsewhere");
    const blank = request({
      metadata: { command: "x", workdir: "elsewhere", toolInput: {} },
    });
    expect(statedShellWorkdir(blank, "/dir")).toBe("/dir/elsewhere");
  });

  test("toolInput.workdir wins over metadata.workdir, even when invalid", () => {
    const both = (input: unknown): PermissionRequest =>
      request({
        metadata: {
          command: "x",
          workdir: "meta",
          toolInput: { workdir: input },
        },
      });
    expect(statedShellWorkdir(both("tool"), "/dir")).toBe("/dir/tool");
    expect(statedShellWorkdir(both(null), "/dir")).toBeUndefined();
    expect(statedShellWorkdir(both(7), "/dir")).toBeUndefined();
  });
});

describe("shellWorkdir", () => {
  test("is the session directory, unchanged, when none is stated", async () => {
    const { dir } = await tree();
    expect(await shellWorkdir(request(), dir)).toBe(dir);
    expect(await shellWorkdir(withWorkdir(""), dir)).toBe(dir);
  });

  test("follows a symlink to its real path", async () => {
    const { dir } = await tree();
    expect(await shellWorkdir(withWorkdir("link"), dir)).toBe(
      await realpath(join(dir, "sub")),
    );
  });

  test("is undefined for a missing path and for a file", async () => {
    const { dir } = await tree();
    expect(await shellWorkdir(withWorkdir("nope"), dir)).toBeUndefined();
    expect(await shellWorkdir(withWorkdir("f"), dir)).toBeUndefined();
    expect(await shellWorkdir(withWorkdir(7), dir)).toBeUndefined();
  });

  test("returns the real path of a symlink that leaves the roots", async () => {
    const { dir, other } = await tree();
    expect(await shellWorkdir(withWorkdir("out"), dir)).toBe(
      await realpath(other),
    );
  });

  test("a workdir equal to the session directory through a symlinked parent returns the real path", async () => {
    const { dir } = await tree();
    // The temp directory itself sits under a symlinked parent on some hosts, so the real path differs from the lexical one.
    const viaParent = join(dir, "sub", "..");
    expect(await shellWorkdir(withWorkdir(viaParent), dir)).toBe(
      await realpath(dir),
    );
    const alias = join(dir, "alias");
    await symlink(dir, alias);
    expect(await shellWorkdir(withWorkdir("."), alias)).toBe(
      await realpath(alias),
    );
    expect(await shellWorkdir(withWorkdir(alias), alias)).toBe(
      await realpath(alias),
    );
  });

  test("a symlinked session directory with no workdir stated stays as given", async () => {
    const { dir } = await tree();
    const alias = join(dir, "alias");
    await symlink(dir, alias);
    expect(await shellWorkdir(request(), alias)).toBe(alias);
  });
});

describe("startDirectoryFor", () => {
  test("carries the directory when it is usable", async () => {
    const { dir } = await tree();
    expect(await startDirectoryFor(request(), dir)).toEqual({ directory: dir });
  });

  test.each([
    ["a file", "f"],
    ["a missing path", "nope"],
    ["a NUL value", "a\0b"],
    ["a non-string value", 7],
  ])("carries a reason when the workdir is %s", async (_name, workdir) => {
    const { dir } = await tree();
    const start = await startDirectoryFor(withWorkdir(workdir), dir);
    expect(start.directory).toBeUndefined();
    expect(start.reason).toBe("the shell workdir is not an existing directory");
  });
});
