import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  expectedText,
  manifestFixture,
  packageEvidence,
  type RecordFields,
  requested,
} from "./package-script-fixtures.ts";

const SCRIPTS = JSON.stringify({
  scripts: { check: "printf ok", "check.ts": "printf ts", num: 5 },
});
const NO_MANIFEST = "no manifest found in the bounded parent search";

function located(directory: string, script: string): RecordFields {
  return {
    ...requested(script),
    directory,
    manifest: join(directory, "package.json"),
  };
}

function undefinedScript(directory: string, script: string): RecordFields {
  return {
    ...located(directory, script),
    status: "unavailable",
    reason: "requested manifest script is not defined",
  };
}

function included(directory: string, command: string): string {
  return expectedText(
    [{ ...located(directory, "check"), command, status: "included" }],
    "included",
  );
}

test.each([
  "npm install",
  "npm",
  "npm run",
  "npm exec check",
  "npm run check.ts",
  // These forms are read for npm only, so here `app` is not taken as a value.
  "pnpm --prefi app run check",
  "pnpm -prefix app run check",
  "pnpm -sC app run check",
])("%p gathers nothing", async (command) => {
  const directory = await manifestFixture(SCRIPTS);
  expect(await packageEvidence(directory, command)).toBe("");
});

test("run-script expands like run", async () => {
  const directory = await manifestFixture(SCRIPTS);
  expect(await packageEvidence(directory, "npm run-script check")).toBe(
    included(directory, "printf ok"),
  );
});

test.each([
  [
    "npm --prefix sub run check",
    "runtime directory or workspace selection is not resolved",
  ],
  [
    "env --chdir=sub npm run check",
    "wrapped script working directory is unresolved",
  ],
  ['cd "$X" && npm run check', "script working directory is unresolved"],
])("%p is an unresolved record", async (command, reason) => {
  const directory = await manifestFixture(SCRIPTS);
  expect(await packageEvidence(directory, command)).toBe(
    expectedText([{ ...requested("check"), status: "unavailable", reason }]),
  );
});

test.each(["missing", "num"])("script %p is not defined", async (script) => {
  const directory = await manifestFixture(SCRIPTS);
  expect(await packageEvidence(directory, `npm run ${script}`)).toBe(
    expectedText([undefinedScript(directory, script)]),
  );
});

test.each([
  "null",
  "5",
  "{}",
  '{"scripts":"x"}',
  '{"scripts":null}',
  '{"scripts":[]}',
])("manifest %p is included but defines no script", async (manifest) => {
  const directory = await manifestFixture(manifest);
  expect(await packageEvidence(directory, "npm run check")).toBe(
    expectedText([undefinedScript(directory, "check")]),
  );
});

test("the manifest search checks the working directory and seven parents", async () => {
  const directory = await manifestFixture(
    JSON.stringify({ scripts: { check: "printf deep" } }),
  );
  const deep = join(directory, "a/b/c/d/e/f/g/h");
  await mkdir(deep, { recursive: true });
  expect(
    await packageEvidence(directory, "cd a/b/c/d/e/f/g && npm run check"),
  ).toBe(included(directory, "printf deep"));
  expect(
    await packageEvidence(directory, "cd a/b/c/d/e/f/g/h && npm run check"),
  ).toBe(
    expectedText([
      { ...located(deep, "check"), status: "unavailable", reason: NO_MANIFEST },
    ]),
  );
});

// Starting at "/" is the only way to reach the root arm before the depth bound;
// a host with a root manifest would legitimately find it.
test.skipIf(existsSync("/package.json"))(
  "the manifest search stops at the filesystem root",
  async () => {
    expect(await packageEvidence("/", "npm run check")).toBe(
      expectedText([
        {
          ...located("/", "check"),
          status: "unavailable",
          reason: NO_MANIFEST,
        },
      ]),
    );
  },
);

describe("workspace selection", () => {
  // The fixtures remove their directories after each test.
  const rootManifest = (): Promise<string> =>
    manifestFixture(
      JSON.stringify({ scripts: { t: "echo ROOT", test: "echo ROOT" } }),
    );

  test.each([
    "npm run t --prefix packages/app",
    "npm run t -w app",
    "npm run t --workspace=app",
    "npm -w app run t",
    "npm -ws run t",
    "pnpm --dir packages/app run t",
    "pnpm -r run t",
    "pnpm -w run t",
    "npm test -w app",
    "npm run t --prefix=packages/app",
    "npm run-script t -w app",
    "pnpm --dir=packages/app run t",
    "npm run t --workspaces",
    "pnpm --recursive run t",
    "pnpm --include-workspace-root run t",
    "pnpm --workspace-root run t",
    "npm run t --ws",
    "npm --ws run t",
    "pnpm --filter-prod app run t",
    "pnpm --filter-prod=app run t",
    // Already unresolved before; kept as regression rows.
    "pnpm --filter app run t",
    "pnpm --filter=app run t",
    "bun --filter app run t",
    "npm --prefi=app run t",
    "npm --prefi app run t",
    "npm run t --prefi=app",
    "npm run t --prefi app",
    "npm run --prefi app t",
    // npm reads a name with any number of dashes.
    "npm -prefix=app run t",
    "npm -prefix app run t",
    "npm run -prefix app t",
    "npm run t -prefix app",
    "npm -prefi=app run t",
    "npm -prefi app run t",
    "npm run t -prefi=app",
    "npm ---prefix=app run t",
    "npm -workspace app run t",
    "npm run t -workspaces",
    "npm -C app run t",
    "npm --C app run t",
    "npm --w app run t",
    // One-letter flags run together.
    "npm -sC app run t",
    "npm -dC=app run t",
    "npm run -gC app t",
    "npm run t -sw app",
    // Ahead of another flag, `C` or `w` takes that flag as its value.
    "npm -Cg run t",
    "npm run t -Cg",
    "npm -wa run t",
    "npm -wC run t",
    // The second `L` is the value of the first.
    "npm -LLC=app run t",
    // npm can take the `--` as the value of the option before it.
    "npm run --no-browser -- t --prefix app",
    "npm --no-otp -- run t -w app",
    "npm run -no-browser -- t -prefix app",
  ])("%s is not resolved to the root manifest", async (command) => {
    const text = await packageEvidence(await rootManifest(), command);
    expect(text).not.toContain("echo ROOT");
    expect(text).toContain("workspace selection is not resolved");
  });

  test.each([
    "npm run t",
    "pnpm run t",
    "yarn run t",
    "npm run t -- --prefix x",
    "npm run t -- --prefi=app",
    "yarn run t --prefi=app",
    "pnpm --prefi=app run t",
    "bun --prefi=app run t",
    "npm -s run t",
    "npm run t -s",
    "npm -iwr run t",
    "npm -include-workspace-root run t",
    // One-dash names that npm does not have.
    "npm -filter run t",
    "npm run t -filter=foo",
    "npm run t -dir x",
    "npm run -recursive t",
    // `-L` takes the letter after it as its value.
    "npm -Lw run t",
    "npm -LC run t",
    "npm run t -Lw",
    // After `--` every word belongs to the script.
    "npm run -- t -prefix app",
    "npm run -- t -sC app",
    "npm run -- t --prefix app",
    "pnpm -prefix=app run t",
    "yarn -prefix=app run t",
    "yarn run t -prefix=app",
    "bun -prefix=app run t",
  ])("%s still shows the root script", async (command) => {
    const text = await packageEvidence(await rootManifest(), command);
    expect(text).toContain("echo ROOT");
    expect(text).not.toContain("workspace selection is not resolved");
  });

  test("reads a long run of flags in linear time", async () => {
    const root = await rootManifest();
    const start = performance.now();
    for (const flag of ["w", "C", "s"])
      await packageEvidence(root, `npm run t -${flag.repeat(120_000)}!`);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
