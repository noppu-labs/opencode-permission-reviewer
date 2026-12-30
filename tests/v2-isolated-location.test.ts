import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  createIsolatedLocation,
  DEFAULT_REVIEWER_BASE,
  isReviewerLocation,
  REFRESH_INTERVAL_MS,
} from "../src/adapters/opencode/v2/isolated-location.ts";

const activate =
  async (): Promise<() => Promise<void>> => async (): Promise<void> => {};
let home: string;
let base: string;
let release: (() => void) | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "reviewer-isolated-v2-test-"));
  base = join(home, "base");
});
afterEach(() => {
  release?.();
  release = undefined;
  rmSync(home, { recursive: true, force: true });
});

async function create(
  target: string = base,
  refreshMs?: number,
): Promise<Awaited<ReturnType<typeof createIsolatedLocation>>> {
  const location = await createIsolatedLocation(activate, target, refreshMs);
  release = location.release;
  return location;
}

test("the default base is under the data directory, not the temporary directory", () => {
  expect(DEFAULT_REVIEWER_BASE.startsWith("~/.local/share/opencode/")).toBe(
    true,
  );
  expect(DEFAULT_REVIEWER_BASE).not.toMatch(/tmp|var\/folders/i);
});

test("the location is a pid-named directory directly under the base", async () => {
  const { directory } = await create();
  expect(dirname(directory)).toBe(base);
  expect(basename(directory)).toMatch(
    new RegExp(`^opencode-reviewer-${process.pid}-`),
  );
});

test("a reviewer location is recognized by its path, also through a link", async () => {
  const { directory } = await create();
  const link = join(home, "link");
  symlinkSync(home, link);
  expect(isReviewerLocation(directory, base)).toBe(true);
  expect(
    isReviewerLocation(join(link, "base", basename(directory)), base),
  ).toBe(true);
  expect(isReviewerLocation(directory)).toBe(false);
  expect(isReviewerLocation(base, base)).toBe(false);
  expect(isReviewerLocation(join(directory, "sub"), base)).toBe(false);
  expect(isReviewerLocation(join(base, "project"), base)).toBe(false);
});

test("the base and the location are mode 0700", async () => {
  const { directory } = await create();
  expect(statSync(base).mode & 0o777).toBe(0o700);
  expect(statSync(directory).mode & 0o777).toBe(0o700);
});

test("a symlinked base is refused and its target stays empty", async () => {
  const realBase = join(home, "real-base");
  mkdirSync(realBase);
  symlinkSync(realBase, join(home, "linked-base"));
  await expect(
    createIsolatedLocation(activate, join(home, "linked-base")),
  ).rejects.toThrow(/not a directory/);
  expect(readdirSync(realBase)).toEqual([]);
});

const DEAD_PID_ALIVE = ((): boolean => {
  try {
    process.kill(999999, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
})();

test.skipIf(DEAD_PID_ALIVE)(
  "a directory abandoned by a dead process is removed on creation",
  async () => {
    mkdirSync(base, { mode: 0o700 });
    const stale = join(base, "opencode-reviewer-999999-x");
    mkdirSync(stale);
    const when = (Date.now() - 25 * 60 * 60 * 1000) / 1000;
    utimesSync(stale, when, when);
    await create();
    for (let i = 0; i < 100 && existsSync(stale); i++)
      await new Promise((done) => setTimeout(done, 50));
    expect(existsSync(stale)).toBe(false);
  },
);

test("the location still holds index.js, package.json and opencode.json with mode 0600", async () => {
  const { directory } = await create();
  for (const name of ["index.js", "package.json", "opencode.json"]) {
    expect(statSync(join(directory, name)).mode & 0o777).toBe(0o600);
  }
  expect(readFileSync(join(directory, "opencode.json"), "utf8")).toContain(
    directory,
  );
});

test("the isolated config turns automatic compaction off", async () => {
  const { directory } = await create();
  const isolated = JSON.parse(
    readFileSync(join(directory, "opencode.json"), "utf8"),
  ) as { compaction?: unknown };
  expect(isolated.compaction).toEqual({ auto: false });
});

const wait = (ms: number): Promise<unknown> =>
  new Promise((done) => setTimeout(done, ms));

function age(path: string): void {
  const when = (Date.now() - 25 * 60 * 60 * 1000) / 1000;
  utimesSync(path, when, when);
}

test("a live location's timestamp is refreshed", async () => {
  const { directory } = await create(base, 20);
  age(directory);
  const aged = statSync(directory).mtimeMs;
  for (let i = 0; i < 100 && statSync(directory).mtimeMs <= aged; i++)
    await wait(20);
  expect(Date.now() - statSync(directory).mtimeMs).toBeLessThan(60 * 1000);
});

test("the refresh continues after release, since the location stays on disk", async () => {
  const { directory, release: stop } = await create(base, 20);
  stop();
  age(directory);
  const aged = statSync(directory).mtimeMs;
  for (let i = 0; i < 100 && statSync(directory).mtimeMs <= aged; i++)
    await wait(20);
  expect(Date.now() - statSync(directory).mtimeMs).toBeLessThan(60 * 1000);
});

test("the default refresh interval is at most an hour", () => {
  expect(REFRESH_INTERVAL_MS).toBeGreaterThan(0);
  expect(REFRESH_INTERVAL_MS).toBeLessThanOrEqual(60 * 60 * 1000);
});
