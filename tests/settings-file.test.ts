import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  type Stats,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBrakeSettings } from "../src/modules/config/services/brake-settings-file.ts";
import { parseJsoncStrict } from "../src/modules/config/services/jsonc.ts";
import {
  containerProblem,
  previewSetting,
  readSettingsFile,
  writeSetting,
} from "../src/modules/config/services/settings-file.ts";

/** The state of a file or directory read through one descriptor, so no path is
 *  checked and then used separately. */
function snapshot(target: string): { info: Stats; text: string } {
  const fd = openSync(target, "r");
  try {
    const info = fstatSync(fd);
    return { info, text: info.isDirectory() ? "" : readFileSync(fd, "utf8") };
  } finally {
    closeSync(fd);
  }
}

let directory: string;
let path: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "settings-file-"));
  path = join(directory, "permission-reviewer.jsonc");
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

const ENFORCE = {
  kind: "set",
  key: "enforcementMode",
  value: "enforce",
} as const;

test("sets enforcementMode and keeps comments and other keys", async () => {
  writeFileSync(path, '{\n  // keep me\n  "audit": true,\n}\n');
  const result = await writeSetting(path, ENFORCE);
  expect(result).toEqual({
    ok: true,
    settings: { enforcementMode: "enforce", escalationMode: "manual" },
  });
  const text = readFileSync(path, "utf8");
  expect(text).toContain("// keep me");
  expect(text).toContain('"audit": true');
  expect(parseJsoncStrict(text).enforcementMode).toBe("enforce");
});

test("creates a missing file with mode 0600", async () => {
  const nested = join(directory, "new", "permission-reviewer.jsonc");
  const result = await writeSetting(nested, {
    kind: "set",
    key: "escalationMode",
    value: "deny",
  });
  expect(result.ok).toBe(true);
  const created = snapshot(nested);
  expect(created.info.mode & 0o777).toBe(0o600);
  expect(snapshot(join(directory, "new")).info.mode & 0o777).toBe(0o700);
  const text = created.text;
  expect(text.endsWith("\n")).toBe(true);
  expect(parseJsoncStrict(text)).toEqual({ escalationMode: "deny" });
});

test("an unchanged value does not rewrite the file", async () => {
  writeFileSync(path, '{ "enforcementMode": "enforce" }\n');
  const before = snapshot(path).info;
  await Bun.sleep(15);
  const result = await writeSetting(path, ENFORCE);
  expect(result.ok).toBe(true);
  const after = snapshot(path).info;
  expect(after.ino).toBe(before.ino);
  expect(after.mtimeMs).toBe(before.mtimeMs);
});

test("an invalid stored value that resolves to the default is rewritten", async () => {
  writeFileSync(path, '{ "enforcementMode": "observe " }\n');
  const result = await writeSetting(path, {
    kind: "set",
    key: "enforcementMode",
    value: "observe",
  });
  expect(result.ok).toBe(true);
  expect(parseJsoncStrict(readFileSync(path, "utf8")).enforcementMode).toBe(
    "observe",
  );
});

test("an invalid value is refused and the file is byte-identical", async () => {
  const original = '{\n  "audit": true, // x\n}\n';
  writeFileSync(path, original);
  const result = await writeSetting(path, {
    kind: "set",
    key: "enforcementMode",
    value: "strict" as never,
  });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message).toContain("observe, enforce");
  expect(readFileSync(path, "utf8")).toBe(original);
});

test("an unknown key is refused as a result and the file is left alone", async () => {
  writeFileSync(path, "{}\n");
  const result = await writeSetting(path, {
    kind: "set",
    key: "policyRules",
    value: "x",
  } as never);
  expect(result).toEqual({
    ok: false,
    message: "policyRules is not a setting the panel edits",
  });
  expect(readFileSync(path, "utf8")).toBe("{}\n");
});

test("a duplicated key that the loader reads differently from the editor is refused", async () => {
  for (const [text, value] of [
    ['{"enforcementMode":"observe","enforcementMode":"enforce"}\n', "observe"],
    ['{"enforcementMode":"enforce","enforcementMode":"observe"}\n', "enforce"],
  ] as const) {
    writeFileSync(path, text);
    const result = await writeSetting(path, {
      kind: "set",
      key: "enforcementMode",
      value,
    });
    expect(result.ok).toBe(false);
    expect(readFileSync(path, "utf8")).toBe(text);
    expect(
      (
        await previewSetting(path, {
          kind: "set",
          key: "enforcementMode",
          value,
        })
      ).ok,
    ).toBe(false);
  }
});

test("a stored value of the wrong type is replaced", async () => {
  for (const stored of ['{"a":1}', "[]", "1", "null"]) {
    writeFileSync(path, `{ "enforcementMode": ${stored} }\n`);
    expect((await writeSetting(path, ENFORCE)).ok).toBe(true);
    expect(parseJsoncStrict(readFileSync(path, "utf8")).enforcementMode).toBe(
      "enforce",
    );
  }
});

test("an existing file keeps its ending, and an empty one becomes an object", async () => {
  writeFileSync(path, '{ "audit": true }');
  await writeSetting(path, ENFORCE);
  expect(readFileSync(path, "utf8").endsWith("\n")).toBe(false);
  for (const blank of ["", "  \n"]) {
    writeFileSync(path, blank);
    expect((await writeSetting(path, ENFORCE)).ok).toBe(true);
    expect(parseJsoncStrict(readFileSync(path, "utf8"))).toEqual({
      enforcementMode: "enforce",
    });
  }
});

test("a write that cannot create its temp file fails cleanly and leaves the directory as it was", async () => {
  if (process.getuid?.() === 0) return;
  writeFileSync(path, "{}\n");
  chmodSync(directory, 0o500);
  try {
    const result = await writeSetting(path, ENFORCE);
    expect(result.ok).toBe(false);
  } finally {
    chmodSync(directory, 0o700);
  }
  expect(readdirSync(directory)).toEqual(["permission-reviewer.jsonc"]);
  expect(readFileSync(path, "utf8")).toBe("{}\n");
});

test("a key that cannot be unset is refused and the file is left alone", async () => {
  const original = '{ "enforcementMode": "enforce" }\n';
  writeFileSync(path, original);
  const result = await writeSetting(path, {
    kind: "unset",
    key: "enforcementMode",
  });
  expect(result.ok).toBe(false);
  expect(readFileSync(path, "utf8")).toBe(original);
});

test("invalid JSONC is reported with the path and left alone", async () => {
  writeFileSync(path, "{ bad");
  const result = await writeSetting(path, ENFORCE);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.message).toContain(path);
    expect(result.message).toContain("not valid JSONC");
  }
  expect(readFileSync(path, "utf8")).toBe("{ bad");
  expect(readdirSync(directory)).toEqual(["permission-reviewer.jsonc"]);
});

test("the brake keys survive a panel write", async () => {
  writeFileSync(
    path,
    '{\n  "emergencyBrake": { "enabled": false, "trustedHosts": ["a.example"] },\n}\n',
  );
  expect((await writeSetting(path, ENFORCE)).ok).toBe(true);
  const raw = parseJsoncStrict(readFileSync(path, "utf8"));
  expect(raw.emergencyBrake).toEqual({
    enabled: false,
    trustedHosts: ["a.example"],
  });
  expect(
    (await writeBrakeSettings(path, { kind: "enabled", value: true })).ok,
  ).toBe(true);
  expect(parseJsoncStrict(readFileSync(path, "utf8")).enforcementMode).toBe(
    "enforce",
  );
});

test("previewSetting never touches the file", async () => {
  const preview = await previewSetting(path, ENFORCE);
  expect(preview).toEqual({
    ok: true,
    settings: { enforcementMode: "enforce", escalationMode: "manual" },
  });
  expect(readdirSync(directory)).toEqual([]);
  writeFileSync(path, "{}\n");
  const before = snapshot(path);
  await previewSetting(path, ENFORCE);
  const after = snapshot(path);
  expect(after.text).toBe("{}\n");
  expect(after.info.ino).toBe(before.info.ino);
  expect(readdirSync(directory)).toEqual(["permission-reviewer.jsonc"]);
});

test("readSettingsFile of a missing file gives the loader defaults", () => {
  expect(readSettingsFile(path)).toEqual({
    status: "missing",
    settings: { enforcementMode: "observe", escalationMode: "manual" },
  });
});

test("readSettingsFile reads stored values and reports invalid JSONC", () => {
  writeFileSync(path, '{ "enforcementMode": "enforce", // c\n}\n');
  expect(readSettingsFile(path)).toEqual({
    status: "ok",
    settings: { enforcementMode: "enforce", escalationMode: "manual" },
  });
  writeFileSync(path, "{ bad");
  const read = readSettingsFile(path);
  expect(read.status).toBe("error");
  if (read.status === "error") expect(read.message).toContain(path);
});

test("containerProblem names the first container that is not an object", () => {
  expect(
    containerProblem({ escalationReviewer: "x" }, [
      "escalationReviewer",
      "model",
    ]),
  ).toBe("escalationReviewer is not an object");
  expect(
    containerProblem({ escalationReviewer: [] }, [
      "escalationReviewer",
      "model",
    ]),
  ).toBe("escalationReviewer is not an object");
  expect(containerProblem({}, ["escalationReviewer", "model"])).toBeUndefined();
  expect(
    containerProblem({ escalationReviewer: {} }, [
      "escalationReviewer",
      "model",
    ]),
  ).toBeUndefined();
  expect(containerProblem({ a: "x" }, ["a"])).toBeUndefined();
});

describe("a write based on an earlier read", () => {
  const OBSERVE_EDIT = {
    kind: "set",
    key: "enforcementMode",
    value: "observe",
  } as const;

  test("is refused when the key changed since, and the file is left alone", async () => {
    writeFileSync(path, '{ "enforcementMode": "enforce" }\n');
    const read = readSettingsFile(path);
    if (read.status !== "ok") throw new Error("read failed");
    const changed = '{ "enforcementMode": "observe", "audit": false }\n';
    writeFileSync(path, changed);
    const result = await writeSetting(path, OBSERVE_EDIT, read.settings);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("changed while saving");
    expect(snapshot(path).text).toBe(changed);
  });

  test("goes ahead when the key is as it was read, whatever else changed", async () => {
    writeFileSync(path, '{ "enforcementMode": "enforce" }\n');
    const read = readSettingsFile(path);
    if (read.status !== "ok") throw new Error("read failed");
    writeFileSync(path, '{ "enforcementMode": "enforce", "audit": false }\n');
    const result = await writeSetting(path, OBSERVE_EDIT, read.settings);
    expect(result.ok).toBe(true);
    expect(parseJsoncStrict(snapshot(path).text)).toEqual({
      enforcementMode: "observe",
      audit: false,
    });
  });

  test("a write with no earlier read is unconditional", async () => {
    writeFileSync(path, '{ "enforcementMode": "enforce" }\n');
    expect((await writeSetting(path, OBSERVE_EDIT)).ok).toBe(true);
  });
});
