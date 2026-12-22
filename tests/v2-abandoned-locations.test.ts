import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeAbandonedLocations } from "../src/adapters/opencode/v2/abandoned-locations.ts";

const HOUR = 60 * 60 * 1000;
let root: string;
let base: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "reviewer-abandoned-test-"));
  base = join(root, "base");
  mkdirSync(base);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function plant(name: string, ageHours: number): string {
  const path = join(base, name);
  mkdirSync(path);
  const when = (Date.now() - ageHours * HOUR) / 1000;
  utimesSync(path, when, when);
  return path;
}

test("removes a directory of a dead process older than 24 hours", async () => {
  const path = plant("opencode-reviewer-999999-x", 25);
  await removeAbandonedLocations(base, { isAlive: () => false });
  expect(existsSync(path)).toBe(false);
});

test("keeps a directory younger than 24 hours", async () => {
  const path = plant("opencode-reviewer-999999-x", 1);
  await removeAbandonedLocations(base, { isAlive: () => false });
  expect(existsSync(path)).toBe(true);
});

test("keeps a directory whose process is alive", async () => {
  const path = plant("opencode-reviewer-999999-x", 25);
  await removeAbandonedLocations(base, { isAlive: () => true });
  expect(existsSync(path)).toBe(true);
});

test("keeps an old directory of a live process with the default check", async () => {
  const path = plant(`opencode-reviewer-${process.pid}-x`, 25);
  await removeAbandonedLocations(base);
  expect(existsSync(path)).toBe(true);
});

test("keeps entries that do not match the name", async () => {
  const path = plant("other-999999-x", 25);
  await removeAbandonedLocations(base, { isAlive: () => false });
  expect(existsSync(path)).toBe(true);
});

test("keeps a symlink entry and its target", async () => {
  const outside = join(root, "outside");
  mkdirSync(outside);
  const when = (Date.now() - 25 * HOUR) / 1000;
  utimesSync(outside, when, when);
  const link = join(base, "opencode-reviewer-999999-l");
  symlinkSync(outside, link);
  lutimesSync(link, when, when);
  await removeAbandonedLocations(base, { isAlive: () => false });
  expect(existsSync(outside)).toBe(true);
  expect(existsSync(link)).toBe(true);
});

test("an unreadable base does not throw", async () => {
  await expect(
    removeAbandonedLocations(join(root, "missing")),
  ).resolves.toBeUndefined();
});
