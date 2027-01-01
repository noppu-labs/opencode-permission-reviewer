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
import type { PanelEdit } from "../src/modules/config/models/panel-keys.ts";
import { writeBrakeSettings } from "../src/modules/config/services/brake-settings-file.ts";
import { parseJsoncStrict } from "../src/modules/config/services/jsonc.ts";
import { resolvePanelSettings } from "../src/modules/config/services/panel-settings.ts";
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
const DEFAULTS = resolvePanelSettings({});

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
    settings: { ...DEFAULTS, enforcementMode: "enforce" },
    warnings: [],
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
    settings: { ...DEFAULTS, enforcementMode: "enforce" },
    warnings: [],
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
    settings: DEFAULTS,
  });
});

test("readSettingsFile reads stored values and reports invalid JSONC", () => {
  writeFileSync(path, '{ "enforcementMode": "enforce", // c\n}\n');
  expect(readSettingsFile(path)).toEqual({
    status: "ok",
    settings: { ...DEFAULTS, enforcementMode: "enforce" },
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

const reviewer = (value: string): PanelEdit => ({
  kind: "set",
  key: "escalationReviewerModel",
  value,
});

const stored = (): Record<string, unknown> =>
  parseJsoncStrict(readFileSync(path, "utf8"));

test("setting the escalation model keeps the object's other fields", async () => {
  writeFileSync(
    path,
    '{\n  "escalationReviewer": { "model": "a/b", "variant": "high", "timeoutMs": 30000 },\n}\n',
  );
  const result = await writeSetting(path, reviewer("c/d"));
  expect(result.ok).toBe(true);
  expect(stored().escalationReviewer).toEqual({
    model: "c/d",
    variant: "high",
    timeoutMs: 30000,
  });
});

test("a missing escalation reviewer is created as just the model", async () => {
  writeFileSync(path, '{ "audit": true }\n');
  expect((await writeSetting(path, reviewer("c/d"))).ok).toBe(true);
  expect(stored()).toEqual({
    audit: true,
    escalationReviewer: { model: "c/d" },
  });
});

test("an escalationReviewer that is a string is reported and not overwritten", async () => {
  const original = '{ "escalationReviewer": "a/b" }\n';
  writeFileSync(path, original);
  const result = await writeSetting(path, reviewer("c/d"));
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.message).toContain("escalationReviewer is not an object");
    expect(result.message).toContain(path);
  }
  expect(readFileSync(path, "utf8")).toBe(original);
});

test("unsetting the escalation model removes the whole object and keeps other keys", async () => {
  writeFileSync(
    path,
    '{\n  // keep\n  "audit": true,\n  "escalationReviewer": { "model": "a/b", "variant": "high" },\n}\n',
  );
  const result = await writeSetting(path, {
    kind: "unset",
    key: "escalationReviewerModel",
  });
  expect(result.ok).toBe(true);
  expect(stored()).toEqual({ audit: true });
  expect(readFileSync(path, "utf8")).toContain("// keep");
  if (result.ok)
    expect(result.settings.escalationReviewerModel).toBeUndefined();
});

test("unsetting an escalation model that is not set leaves the file alone", async () => {
  writeFileSync(path, '{ "audit": true }\n');
  const before = snapshot(path);
  await Bun.sleep(15);
  const result = await writeSetting(path, {
    kind: "unset",
    key: "escalationReviewerModel",
  });
  expect(result.ok).toBe(true);
  expect(snapshot(path).info.mtimeMs).toBe(before.info.mtimeMs);
});

test("a model that is a System One model on the file's own provider is refused with that reason", async () => {
  const original = '{ "systemOneProvider": { "providerID": "acme" } }\n';
  writeFileSync(path, original);
  const result = await writeSetting(path, reviewer("acme/anything"));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message).toContain("systemOneProvider");
  expect(readFileSync(path, "utf8")).toBe(original);
});

test("an escalationReviewer with a field the loader rejects is not edited", async () => {
  const original =
    '{ "escalationReviewer": { "model": "a/b", "variant": "" } }\n';
  writeFileSync(path, original);
  const result = await writeSetting(path, reviewer("c/d"));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message).toContain("fix it first");
  expect(readFileSync(path, "utf8")).toBe(original);
});

test("setting the reviewer model and variant writes them", async () => {
  writeFileSync(path, "{}\n");
  await writeSetting(path, { kind: "set", key: "model", value: "acme/m-1" });
  await writeSetting(path, { kind: "set", key: "variant", value: "high" });
  expect(stored()).toEqual({ model: "acme/m-1", variant: "high" });
});

test("turning denial review on without a System One model warns with the loader's text", async () => {
  writeFileSync(path, "{}\n");
  const result = await writeSetting(path, {
    kind: "set",
    key: "systemOneDenialReview",
    value: true,
  });
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.warnings).toEqual([
      "systemOneDenialReview is inactive: the reviewer model is not a System One model",
    ]);
  }
});

test("only warnings new after the edit are returned", async () => {
  writeFileSync(path, '{ "systemOneEscalation": "reasoning-first" }\n');
  const result = await previewSetting(path, {
    kind: "set",
    key: "systemOneDenialReview",
    value: true,
  });
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("systemOneDenialReview");
  }
});

test("a threshold is written as a number", async () => {
  writeFileSync(path, "{}\n");
  const result = await writeSetting(path, {
    kind: "set",
    key: "confidenceThreshold",
    value: 0.85,
  });
  expect(result.ok).toBe(true);
  expect(stored().confidenceThreshold).toBe(0.85);
});

describe("removing the escalation reviewer", () => {
  const remove: PanelEdit = { kind: "unset", key: "escalationReviewerModel" };

  test("removes a malformed escalationReviewer instead of refusing it", async () => {
    writeFileSync(path, '{ "escalationReviewer": "a/b", "debug": true }\n');
    const result = await writeSetting(path, remove);
    expect(result.ok).toBe(true);
    expect(stored()).toEqual({ debug: true });
  });

  test("removes an escalationReviewer that has no model", async () => {
    writeFileSync(path, '{ "escalationReviewer": { "variant": "high" } }\n');
    const result = await writeSetting(path, remove);
    expect(result.ok).toBe(true);
    expect(stored()).toEqual({});
  });
});

describe("the timing and audit settings in the file", () => {
  const JEV =
    '{ "model": "openrouter/typesafe/jev-1.14", "escalationReviewer": { "model": "a/b" }, "timeoutMs": 60000 }\n';
  const budget = (value: number): PanelEdit => ({
    kind: "set",
    key: "reviewBudgetMs",
    value,
  });

  test("a budget leaving under 15000 ms after the timeout warns on a System One model with an escalation reviewer", async () => {
    writeFileSync(path, JEV);
    const result = await previewSetting(path, budget(70000));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain("15000");
    }
  });

  test("the same budget on the default model warns about nothing", async () => {
    writeFileSync(path, '{ "timeoutMs": 60000 }\n');
    const result = await previewSetting(path, budget(70000));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.warnings).toEqual([]);
  });

  test("unsetting the budget removes the key and leaves valid JSONC", async () => {
    writeFileSync(
      path,
      '// keep\n{\n  "reviewBudgetMs": 70000,\n  "debug": true,\n}\n',
    );
    const result = await writeSetting(path, {
      kind: "unset",
      key: "reviewBudgetMs",
    });
    expect(result.ok).toBe(true);
    expect(stored()).toEqual({ debug: true });
    expect(snapshot(path).text).toContain("// keep");
  });

  test("a device as the audit path is refused and the file is left alone", async () => {
    const original = '{ "debug": true }\n';
    writeFileSync(path, original);
    const result = await writeSetting(path, {
      kind: "set",
      key: "auditPath",
      value: "/dev/null",
    });
    expect(result.ok).toBe(false);
    expect(snapshot(path).text).toBe(original);
  });

  test("booleans are written as booleans", async () => {
    writeFileSync(path, "{}\n");
    await writeSetting(path, { kind: "set", key: "debug", value: true });
    await writeSetting(path, { kind: "set", key: "audit", value: false });
    expect(stored()).toEqual({ debug: true, audit: false });
  });
});

const INVALID_STORED = [
  ["model", { model: "a/" }, '"a/"', DEFAULTS.model],
  ["model", { model: null }, "null", DEFAULTS.model],
  ["model", { model: "x".repeat(200) }, `"${"x".repeat(79)}…`, DEFAULTS.model],
  [
    "reasoningReviewerAllowStrictness",
    { reasoningReviewerAllowStrictness: "Strict" },
    '"Strict"',
    "strict",
  ],
  [
    "sessionSteeringStrictness",
    { sessionSteeringStrictness: "Strict" },
    '"Strict"',
    "strict",
  ],
  [
    "otherPluginAskStrictness",
    { otherPluginAskStrictness: "Strict" },
    '"Strict"',
    "strict",
  ],
  [
    "systemOneEscalation",
    { systemOneEscalation: "Standard" },
    '"Standard"',
    "standard",
  ],
  ["escalationMode", { escalationMode: "DENY" }, '"DENY"', "manual"],
  ["auditPath", { auditPath: "logs/a.jsonl" }, '"logs/a.jsonl"', undefined],
  ["auditPath", { auditPath: "~/" }, '"~/"', undefined],
  [
    "escalationReviewerModel",
    { escalationReviewer: { model: "a/" } },
    '"a/"',
    undefined,
  ],
  [
    "escalationReviewerModel",
    { escalationReviewer: "a/b" },
    '"a/b"',
    undefined,
  ],
] as const;

describe("a stored text value the loader does not use", () => {
  test.each(INVALID_STORED)(
    "%s in %j is reported as stored",
    (key, raw, shown, resolved) => {
      writeFileSync(path, JSON.stringify(raw));
      const read = readSettingsFile(path);
      if (read.status === "error") throw new Error(read.message);
      expect(read.settings[key]).toBe(resolved);
      expect(read.invalid).toEqual({ [key]: shown });
    },
  );

  test.each([
    {},
    { model: "a/b", variant: "high", auditPath: " /var/log/a.jsonl " },
    { auditPath: "/x/audit.jsonl/" },
    { escalationReviewer: { model: "a/b" } },
    { timeoutMs: 1, debug: "yes", confidenceThreshold: "high" },
  ])("%j reports none", (raw) => {
    writeFileSync(path, JSON.stringify(raw));
    expect(readSettingsFile(path)).not.toHaveProperty("invalid");
  });
});
