import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensurePrivateDirectory } from "../src/utils/private-directory.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "private-directory-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("creates a missing directory with mode 0700", async () => {
  const dir = join(root, "a", "b");
  expect(await ensurePrivateDirectory(dir)).toBe(dir);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
});

test("tightens an existing directory to 0700", async () => {
  const dir = join(root, "open");
  mkdirSync(dir, { mode: 0o755 });
  chmodSync(dir, 0o755);
  await ensurePrivateDirectory(dir);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
});

test("refuses a symlink to a directory", async () => {
  const real = join(root, "real");
  const link = join(root, "link");
  mkdirSync(real, { mode: 0o755 });
  chmodSync(real, 0o755);
  symlinkSync(real, link);
  await expect(ensurePrivateDirectory(link)).rejects.toThrow(/not a directory/);
  expect(statSync(real).mode & 0o777).toBe(0o755);
});

test("refuses a regular file", async () => {
  const file = join(root, "file");
  writeFileSync(file, "x");
  await expect(ensurePrivateDirectory(file)).rejects.toThrow(/not a directory/);
});

test("refuses a directory owned by another user", async () => {
  const dir = join(root, "owned");
  mkdirSync(dir);
  const uid = process.getuid?.();
  if (uid === undefined) return;
  const spy = spyOn(process, "getuid").mockReturnValue(uid + 1);
  try {
    await expect(ensurePrivateDirectory(dir)).rejects.toThrow(/another user/);
  } finally {
    spy.mockRestore();
  }
});
