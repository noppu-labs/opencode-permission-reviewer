import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveEmergencyBrake } from "../src/modules/config/models/config-emergency-brake.ts";
import {
  readBrakeSettingsFile,
  writeBrakeSettings,
} from "../src/modules/config/services/brake-settings-file.ts";
import { parseJsoncStrict } from "../src/modules/config/services/jsonc.ts";

let directory: string;
let path: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "brake-settings-file-"));
  path = join(directory, "permission-reviewer.jsonc");
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function fileSnapshot(path: string): {
  info: { mode: number; ino: number };
  text: string;
} {
  const fd = openSync(path, "r");
  try {
    return { info: fstatSync(fd), text: readFileSync(fd, "utf8") };
  } finally {
    closeSync(fd);
  }
}

const COMMENTED = `{
  // keep me
  "model": "x", /* inline */
  "emergencyBrake": {
    "enabled": true, // the brake
    "rules": {
      "systemDestruction": true,
    },
  },
  "other": [1, 2,],
}
`;

function emergencyBrakeSpan(text: string): [number, number] {
  const start = text.indexOf('"emergencyBrake"');
  return [start, text.indexOf("\n  },\n", start) + 6];
}

test("a rule edit keeps comments, trailing commas and unrelated keys", async () => {
  writeFileSync(path, COMMENTED);
  const result = await writeBrakeSettings(path, {
    kind: "rule",
    rule: "deviceDestruction",
    value: false,
  });
  expect(result.ok).toBe(true);
  const after = readFileSync(path, "utf8");
  const [from] = emergencyBrakeSpan(COMMENTED);
  const [afterFrom] = emergencyBrakeSpan(after);
  expect(after.slice(0, afterFrom)).toBe(COMMENTED.slice(0, from));
  expect(after.slice(after.indexOf('  "other"'))).toBe(
    COMMENTED.slice(COMMENTED.indexOf('  "other"')),
  );
  expect(after).toContain("// the brake");
  expect(parseJsoncStrict(after).emergencyBrake).toEqual({
    enabled: true,
    rules: { systemDestruction: true, deviceDestruction: false },
  });
});

test("a rule edit to ask keeps comments and reads back as ask", async () => {
  writeFileSync(path, COMMENTED);
  const result = await writeBrakeSettings(path, {
    kind: "rule",
    rule: "credentialExport",
    value: "ask",
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.settings.rules.credentialExport).toBe("ask");
  const after = readFileSync(path, "utf8");
  expect(after).toContain("// keep me");
  expect(after).toContain("// the brake");
  expect(after).toContain("/* inline */");
  expect(parseJsoncStrict(after).emergencyBrake).toEqual({
    enabled: true,
    rules: { systemDestruction: true, credentialExport: "ask" },
  });
  expect(readBrakeSettingsFile(path)).toMatchObject({
    status: "ok",
    settings: { rules: { credentialExport: "ask" } },
  });
});

test("an enabled edit changes only that value", async () => {
  writeFileSync(path, COMMENTED);
  await writeBrakeSettings(path, { kind: "enabled", value: false });
  expect(readFileSync(path, "utf8")).toBe(
    COMMENTED.replace('"enabled": true', '"enabled": false'),
  );
});

test("the settings returned equal the resolved written file", async () => {
  writeFileSync(path, COMMENTED);
  const result = await writeBrakeSettings(path, {
    kind: "addHost",
    host: "*.Example.com",
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const onDisk = parseJsoncStrict(readFileSync(path, "utf8")).emergencyBrake;
  expect(result.settings).toEqual(resolveEmergencyBrake(onDisk).settings);
  expect(result.settings.trustedHosts).toEqual(["*.example.com"]);
});

test("a missing file is created owner-only holding only the key", async () => {
  const nested = join(directory, "a", "b", "permission-reviewer.jsonc");
  const result = await writeBrakeSettings(nested, {
    kind: "rule",
    rule: "credentialExport",
    value: false,
  });
  expect(result.ok).toBe(true);
  const created = fileSnapshot(nested);
  expect(created.info.mode & 0o777).toBe(0o600);
  expect(statSync(join(directory, "a")).mode & 0o777).toBe(0o700);
  expect(parseJsoncStrict(created.text)).toEqual({
    emergencyBrake: { rules: { credentialExport: false } },
  });
  expect(readdirSync(join(directory, "a", "b"))).toEqual([
    "permission-reviewer.jsonc",
  ]);
});

test("a blank existing file is treated as an empty object", async () => {
  writeFileSync(path, "\n");
  const result = await writeBrakeSettings(path, {
    kind: "enabled",
    value: false,
  });
  expect(result.ok).toBe(true);
  expect(parseJsoncStrict(readFileSync(path, "utf8"))).toEqual({
    emergencyBrake: { enabled: false },
  });
});

test("a symlinked config is refused and its target is untouched", async () => {
  const target = join(directory, "target.jsonc");
  writeFileSync(target, "{}");
  symlinkSync(target, path);
  const result = await writeBrakeSettings(path, {
    kind: "enabled",
    value: false,
  });
  expect(result.ok).toBe(false);
  expect(readFileSync(target, "utf8")).toBe("{}");
});

test("a directory in place of the file is refused", async () => {
  mkdirSync(path);
  const result = await writeBrakeSettings(path, {
    kind: "enabled",
    value: false,
  });
  expect(result.ok).toBe(false);
});

test("malformed text is refused and left unchanged", async () => {
  writeFileSync(path, "{ bad");
  const result = await writeBrakeSettings(path, {
    kind: "enabled",
    value: false,
  });
  expect(result.ok).toBe(false);
  expect(readFileSync(path, "utf8")).toBe("{ bad");
});

test.each([
  ["emergencyBrake", '{ "emergencyBrake": [] }'],
  ["emergencyBrake", '{ "emergencyBrake": null }'],
  ["rules", '{ "emergencyBrake": { "rules": [] } }'],
  ["trustedHosts", '{ "emergencyBrake": { "trustedHosts": "a.b" } }'],
])("a wrong-typed %s is refused naming the field", async (field, text) => {
  writeFileSync(path, text);
  const result = await writeBrakeSettings(path, {
    kind: "addHost",
    host: "example.com",
  });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message).toContain(field);
  expect(readFileSync(path, "utf8")).toBe(text);
});

test("addHost normalises the pattern before storing it", async () => {
  const result = await writeBrakeSettings(path, {
    kind: "addHost",
    host: "  OmniRoute.Linksy.AU ",
  });
  expect(result.ok).toBe(true);
  expect(parseJsoncStrict(readFileSync(path, "utf8")).emergencyBrake).toEqual({
    trustedHosts: ["omniroute.linksy.au"],
  });
});

test("addHost appends to an existing list", async () => {
  writeFileSync(
    path,
    '{ "emergencyBrake": { "trustedHosts": ["a.example"] } }',
  );
  await writeBrakeSettings(path, { kind: "addHost", host: "b.example" });
  expect(
    readBrakeSettingsFile(path).status === "ok" && readBrakeSettingsFile(path),
  ).toMatchObject({ settings: { trustedHosts: ["a.example", "b.example"] } });
});

test.each(["*", "10.0.0.1", "https://a.example", "a.example:8080", ""])(
  "addHost refuses %p without touching the file",
  async (host) => {
    const result = await writeBrakeSettings(path, { kind: "addHost", host });
    expect(result.ok).toBe(false);
    expect(existsSync(path)).toBe(false);
  },
);

test("removeHost removes every spelling of the host and keeps the rest", async () => {
  writeFileSync(
    path,
    '{ "emergencyBrake": { "trustedHosts": ["a.example", "B.Example", "c.example", "b.example"] } }',
  );
  const result = await writeBrakeSettings(path, {
    kind: "removeHost",
    host: "b.example",
  });
  expect(result).toMatchObject({
    ok: true,
    settings: { trustedHosts: ["a.example", "c.example"] },
  });
  expect(parseJsoncStrict(readFileSync(path, "utf8")).emergencyBrake).toEqual({
    trustedHosts: ["a.example", "c.example"],
  });
});

test.each([
  [
    { kind: "enabled", value: true },
    '{ "emergencyBrake": { "enabled": true } }',
  ],
  [
    { kind: "rule", rule: "systemDestruction", value: false },
    '{ "emergencyBrake": { "rules": { "systemDestruction": false } } }',
  ],
  [
    { kind: "addHost", host: "A.example" },
    '{ "emergencyBrake": { "trustedHosts": ["a.example"] } }',
  ],
  [{ kind: "removeHost", host: "a.example" }, "{ /* none */ }"],
] as const)("a no-op edit %p leaves the file untouched", async (edit, text) => {
  writeFileSync(path, text);
  const before = fileSnapshot(path);
  const result = await writeBrakeSettings(path, edit);
  expect(result.ok).toBe(true);
  const after = fileSnapshot(path);
  expect(after.text).toBe(text);
  expect(after.info.ino).toBe(before.info.ino);
});

test("a no-op edit on a missing file creates nothing", async () => {
  const result = await writeBrakeSettings(path, {
    kind: "removeHost",
    host: "a.example",
  });
  expect(result.ok).toBe(true);
  expect(existsSync(path)).toBe(false);
});

test("a pre-planted symlink at a predictable temp name is not followed", async () => {
  const victim = join(directory, "victim.txt");
  writeFileSync(victim, "keep");
  writeFileSync(path, "{}");
  for (const name of [
    `${path}.tmp`,
    `${path}.${process.pid}.tmp`,
    `${path}.${process.pid}.0.tmp`,
  ]) {
    symlinkSync(victim, name);
  }
  const result = await writeBrakeSettings(path, {
    kind: "enabled",
    value: false,
  });
  expect(result.ok).toBe(true);
  expect(readFileSync(victim, "utf8")).toBe("keep");
});

test("no temp file is left behind after a write", async () => {
  await writeBrakeSettings(path, { kind: "enabled", value: false });
  expect(readdirSync(directory)).toEqual(["permission-reviewer.jsonc"]);
});

test("a failed write removes its temp file and reports the error", async () => {
  writeFileSync(path, "{}");
  mkdirSync(join(directory, "sub"));
  const result = await writeBrakeSettings(path, {
    kind: "enabled",
    value: false,
  });
  expect(result.ok).toBe(true);
  rmSync(path);
  mkdirSync(path);
  const failed = await writeBrakeSettings(path, {
    kind: "enabled",
    value: true,
  });
  expect(failed.ok).toBe(false);
  expect(readdirSync(directory).sort()).toEqual([
    "permission-reviewer.jsonc",
    "sub",
  ]);
});

test("readBrakeSettingsFile reports missing, ok and error", () => {
  expect(readBrakeSettingsFile(path)).toMatchObject({
    status: "missing",
    settings: { enabled: true },
  });
  writeFileSync(path, '{ "emergencyBrake": { "enabled": false } } // c');
  expect(readBrakeSettingsFile(path)).toMatchObject({
    status: "ok",
    settings: { enabled: false },
  });
  writeFileSync(path, "{ bad");
  expect(readBrakeSettingsFile(path).status).toBe("error");
});

test("the modules do not import jsonc-parser eagerly", () => {
  const read = (file: string): string =>
    readFileSync(
      join(import.meta.dir, "../src/modules/config/services", file),
      "utf8",
    );
  for (const file of ["brake-settings-file.ts", "settings-file-io.ts"]) {
    expect(read(file)).not.toMatch(/^import .*["']jsonc-parser["']/m);
  }
  expect(read("settings-file-io.ts")).toContain('await import("jsonc-parser")');
});
