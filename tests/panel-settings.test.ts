import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ReasoningReviewerAllowStrictness } from "../src/kernel/reviewer-config.ts";
import {
  CONFIDENCE_FLOORS,
  REVIEW_BUDGET_BOUNDS,
  REVIEW_TIMEOUT,
} from "../src/modules/config/models/config-knobs.ts";
import {
  type KeySpec,
  PANEL_KEYS,
  type PanelEdit,
  type PanelKey,
  type PanelSettings,
} from "../src/modules/config/models/panel-keys.ts";
import { resolveConfig } from "../src/modules/config/services/config.ts";
import {
  confirmationOf,
  looseningOf,
} from "../src/modules/config/services/panel-loosening.ts";
import {
  decodePanelSettings,
  newWarnings,
  panelSettingsOf,
  resolvePanelSettings,
  samePanelValue,
  validatePanelEdit,
} from "../src/modules/config/services/panel-settings.ts";
import { valueProblem } from "../src/modules/config/services/panel-values.ts";

const KEYS = Object.keys(PANEL_KEYS) as PanelKey[];

/** An edit as it could arrive from outside the type system. */
const unchecked = (edit: object): PanelEdit => edit as PanelEdit;

test("enforcementMode accepts observe and enforce only", () => {
  expect(
    validatePanelEdit({
      kind: "set",
      key: "enforcementMode",
      value: "enforce",
    }),
  ).toBeUndefined();
  expect(
    validatePanelEdit({
      kind: "set",
      key: "enforcementMode",
      value: "observe",
    }),
  ).toBeUndefined();
  const refused = validatePanelEdit(
    unchecked({ kind: "set", key: "enforcementMode", value: "strict" }),
  );
  expect(refused).toContain("observe");
  expect(refused).toContain("enforce");
  expect(
    validatePanelEdit(
      unchecked({ kind: "set", key: "enforcementMode", value: true }),
    ),
  ).toBeDefined();
});

test("a key that is not optional cannot be unset", () => {
  expect(
    validatePanelEdit({ kind: "unset", key: "enforcementMode" }),
  ).toContain("cannot be unset");
});

test("enforce to observe loosens, observe to enforce does not", () => {
  const edit = (value: "observe" | "enforce"): PanelEdit => ({
    kind: "set",
    key: "enforcementMode",
    value,
  });
  expect(
    looseningOf(edit("observe"), { enforcementMode: "enforce" }),
  ).toContain("never enforces policy rules or actor gates");
  expect(
    looseningOf(edit("enforce"), { enforcementMode: "observe" }),
  ).toBeUndefined();
  expect(
    looseningOf(
      { kind: "unset", key: "enforcementMode" },
      {
        enforcementMode: "enforce",
      },
    ),
  ).toBeUndefined();
});

test("deny to manual loosens", () => {
  const edit = { kind: "set", key: "escalationMode", value: "manual" } as const;
  expect(looseningOf(edit, { escalationMode: "deny" })).toContain(
    "can stall on a prompt",
  );
  expect(
    looseningOf(
      { kind: "set", key: "escalationMode", value: "deny" },
      { escalationMode: "manual" },
    ),
  ).toBeUndefined();
});

test("looseningOf compares against the file value, not the running value", () => {
  // The file says observe: picking enforce tightens it, whatever the server runs.
  expect(
    looseningOf(
      { kind: "set", key: "enforcementMode", value: "enforce" },
      { enforcementMode: "observe" },
    ),
  ).toBeUndefined();
  // The file says enforce: picking observe loosens it.
  expect(
    looseningOf(
      { kind: "set", key: "enforcementMode", value: "observe" },
      { enforcementMode: "enforce" },
    ),
  ).toBeDefined();
});

function endpoints(spec: KeySpec): unknown[] {
  switch (spec.kind) {
    case "enum":
      return [...spec.options];
    case "bool":
      return [true, false];
    case "int":
    case "number":
      return [spec.min, spec.max];
    case "text":
      return [
        spec.shape === "reviewer-model"
          ? "session"
          : spec.shape === "provider/model"
            ? "acme/model-1"
            : join(tmpdir(), "panel-no-such-dir", "audit.jsonl"),
      ];
  }
}

test("an unknown key is refused, not thrown on", () => {
  for (const key of ["policyRules", "actorProfiles", "__proto__", "toString"]) {
    expect(
      validatePanelEdit(unchecked({ kind: "set", key, value: "x" })),
    ).toContain("not a setting");
    expect(validatePanelEdit(unchecked({ kind: "unset", key }))).toContain(
      "not a setting",
    );
  }
});

test("the table never reaches the policy rules, actor profiles or risk policy", () => {
  for (const key of KEYS) {
    const [first] = PANEL_KEYS[key].path;
    expect(["policyRules", "actorProfiles", "riskPolicy"]).not.toContain(first);
  }
  for (const name of ["policyRules", "actorProfiles", "riskPolicy"]) {
    expect(KEYS as string[]).not.toContain(name);
  }
});

test("each enum key's options are exactly the values the loader honours", () => {
  for (const key of KEYS) {
    const spec: KeySpec = PANEL_KEYS[key];
    if (spec.kind !== "enum") continue;
    const candidates = [...spec.options, "strict", "", "Enforce", " observe"];
    for (const candidate of candidates) {
      const raw = spec.path.reduceRight<Record<string, unknown>>(
        (inner, step) => ({ [step]: inner }),
        candidate as never,
      );
      expect(resolvePanelSettings(raw)[key] === candidate).toBe(
        spec.options.includes(candidate),
      );
    }
  }
});

test("every table key round-trips through the loader", () => {
  for (const key of KEYS) {
    const spec: KeySpec = PANEL_KEYS[key];
    for (const value of endpoints(spec)) {
      expect(
        validatePanelEdit({ kind: "set", key, value } as never),
      ).toBeUndefined();
      const raw = spec.path.reduceRight<Record<string, unknown>>(
        (inner, step) => ({ [step]: inner }),
        value as never,
      );
      expect(resolvePanelSettings(raw)[key]).toBe(value as never);
    }
  }
});

const DEFAULTS: PanelSettings = {
  enforcementMode: "observe",
  escalationMode: "manual",
  model: "session",
  variant: "default",
  systemOneEscalation: "standard",
  reasoningReviewerAllowStrictness: "balanced",
  sessionSteeringStrictness: "balanced",
  otherPluginAskStrictness: "balanced",
  systemOneDenialReview: false,
  protectedConfigEscalation: true,
  confidenceThreshold: 0.7,
  systemOneConfidenceThreshold: 0.4,
  systemOneReasoningThreshold: 0.38,
  systemOneSupportingConfidenceThreshold: 0.3,
  systemOneScopeAlignmentThreshold: 0.5,
  systemOneIncompleteEvidenceConfidenceThreshold: 0.7,
  timeoutMs: 120000,
  audit: true,
  askDecisions: true,
  retainReviewSessions: false,
  debug: false,
};

test("panelSettingsOf fills the loader defaults, leaving optional keys absent", () => {
  expect(panelSettingsOf(resolveConfig({}))).toEqual(DEFAULTS);
  expect(resolvePanelSettings({ enforcementMode: "enforce" })).toEqual({
    ...DEFAULTS,
    enforcementMode: "enforce",
  });
});

test("decodePanelSettings returns undefined for non-objects, wrong-typed fields and unknown values", () => {
  expect(decodePanelSettings(undefined)).toBeUndefined();
  expect(decodePanelSettings("x")).toBeUndefined();
  expect(decodePanelSettings([])).toBeUndefined();
  // A missing key is not "not set": a partial object is not decoded at all.
  expect(decodePanelSettings({})).toBeUndefined();
  expect(decodePanelSettings({ enforcementMode: "enforce" })).toBeUndefined();
  expect(decodePanelSettings({ enforcementMode: "strict" })).toBeUndefined();
  expect(decodePanelSettings({ enforcementMode: 1 })).toBeUndefined();
  expect(
    decodePanelSettings({ ...DEFAULTS, escalationMode: "x" }),
  ).toBeUndefined();
  const { variant: _variant, ...withoutVariant } = DEFAULTS;
  expect(decodePanelSettings(withoutVariant)).toBeUndefined();
  expect(
    decodePanelSettings({ ...DEFAULTS, escalationMode: "deny", extra: 1 }),
  ).toEqual({ ...DEFAULTS, escalationMode: "deny" });
});

test("samePanelValue compares one key", () => {
  expect(
    samePanelValue(
      { enforcementMode: "enforce", escalationMode: "deny" },
      { enforcementMode: "enforce", escalationMode: "manual" },
      "enforcementMode",
    ),
  ).toBe(true);
  expect(
    samePanelValue(
      { enforcementMode: "enforce" },
      { enforcementMode: "observe" },
      "enforcementMode",
    ),
  ).toBe(false);
});

const INT: KeySpec = {
  kind: "int",
  path: ["n"],
  min: 5000,
  max: 600000,
};
const NUM: KeySpec = {
  kind: "number",
  path: ["n"],
  min: 0.5,
  max: 1,
};

test("numeric kinds refuse non-numbers, NaN, fractions of an integer key and out-of-range values", () => {
  for (const bad of [
    "60s",
    "6e4",
    Number.NaN,
    60000.5,
    1000,
    600001,
    "",
    null,
  ]) {
    expect(valueProblem("timeoutMs", INT, bad)).toContain("5000 to 600000");
  }
  expect(valueProblem("timeoutMs", INT, 5000)).toBeUndefined();
  for (const bad of [
    "0.5abc",
    Number.NaN,
    Number.POSITIVE_INFINITY,
    0.2,
    1.1,
    -1,
  ]) {
    expect(valueProblem("confidenceThreshold", NUM, bad)).toContain("0.5 to 1");
  }
  expect(valueProblem("confidenceThreshold", NUM, 0.75)).toBeUndefined();
});

test("bool and text kinds", () => {
  const bool: KeySpec = { kind: "bool", path: ["b"] };
  const text: KeySpec = { kind: "text", path: ["t"] };
  expect(valueProblem("debug", bool, "true")).toBeDefined();
  expect(valueProblem("debug", bool, false)).toBeUndefined();
  expect(valueProblem("auditPath", text, "  ")).toBeDefined();
  expect(valueProblem("auditPath", text, 3)).toBeDefined();
  expect(valueProblem("auditPath", text, "a.jsonl")).toBeUndefined();
});

test("model and escalationReviewerModel must look like provider/model", () => {
  for (const key of ["model", "escalationReviewerModel"] as const) {
    expect(
      validatePanelEdit(unchecked({ kind: "set", key, value: "no-slash" })),
    ).toContain("provider/model");
    expect(
      validatePanelEdit(unchecked({ kind: "set", key, value: "  " })),
    ).toContain("non-empty");
  }
  expect(
    validatePanelEdit({ kind: "set", key: "model", value: "acme/model-1" }),
  ).toBeUndefined();
});

test("escalationReviewerModel refuses a System One model", () => {
  const refused = validatePanelEdit({
    kind: "set",
    key: "escalationReviewerModel",
    value: "openrouter/liquid/d1-fast",
  });
  expect(refused).toContain("System One");
  // The same id is fine as the reviewer model itself.
  expect(
    validatePanelEdit({
      kind: "set",
      key: "model",
      value: "openrouter/liquid/d1-fast",
    }),
  ).toBeUndefined();
});

test("only the escalation model can be unset, and unset removes the whole reviewer", () => {
  expect(
    validatePanelEdit({ kind: "unset", key: "escalationReviewerModel" }),
  ).toBeUndefined();
  expect(validatePanelEdit({ kind: "unset", key: "model" })).toContain(
    "cannot be unset",
  );
  expect(PANEL_KEYS.escalationReviewerModel.unsetPath).toEqual([
    "escalationReviewer",
  ]);
});

test("every threshold takes its bounds from the loader's table", () => {
  for (const key of Object.keys(CONFIDENCE_FLOORS) as Array<
    keyof typeof CONFIDENCE_FLOORS
  >) {
    const [min, max] = CONFIDENCE_FLOORS[key];
    expect(PANEL_KEYS[key]).toMatchObject({ kind: "number", min, max });
  }
});

test("confidenceThreshold below its floor is refused with the bounds", () => {
  const refused = validatePanelEdit({
    kind: "set",
    key: "confidenceThreshold",
    value: 0.4,
  });
  expect(refused).toContain("0.5");
  expect(refused).toContain("1");
  expect(
    validatePanelEdit({
      kind: "set",
      key: "systemOneConfidenceThreshold",
      value: 0.2,
    }),
  ).toContain("0.3");
});

test("each gate refuses 1.1 and -0.1, accepts 0 and 1", () => {
  for (const key of [
    "systemOneReasoningThreshold",
    "systemOneSupportingConfidenceThreshold",
    "systemOneScopeAlignmentThreshold",
    "systemOneIncompleteEvidenceConfidenceThreshold",
  ] as const) {
    for (const value of [1.1, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(validatePanelEdit({ kind: "set", key, value })).toContain(
        "0 to 1",
      );
    }
    for (const value of [0, 1]) {
      expect(validatePanelEdit({ kind: "set", key, value })).toBeUndefined();
    }
  }
});

test("lowering a threshold loosens, raising does not", () => {
  const edit = (value: number): PanelEdit => ({
    kind: "set",
    key: "confidenceThreshold",
    value,
  });
  expect(looseningOf(edit(0.6), { confidenceThreshold: 0.7 })).toContain(
    "fewer decisions come to you",
  );
  expect(looseningOf(edit(0.8), { confidenceThreshold: 0.7 })).toBeUndefined();
  expect(looseningOf(edit(0.7), { confidenceThreshold: 0.7 })).toBeUndefined();
});

test("denial review off to on loosens, on to off does not", () => {
  const edit = (value: boolean): PanelEdit => ({
    kind: "set",
    key: "systemOneDenialReview",
    value,
  });
  expect(looseningOf(edit(true), { systemOneDenialReview: false })).toContain(
    "can allow them",
  );
  expect(
    looseningOf(edit(false), { systemOneDenialReview: true }),
  ).toBeUndefined();
});

test("every key that can loosen has confirmation copy", () => {
  for (const key of KEYS) {
    const spec: KeySpec = PANEL_KEYS[key];
    let edit: PanelEdit | undefined;
    let file: PanelSettings = {};
    if (spec.kind === "enum" && spec.loosen?.[0] !== undefined) {
      const [from, to] = spec.loosen[0];
      edit = { kind: "set", key, value: to } as PanelEdit;
      file = { [key]: from } as PanelSettings;
    } else if (spec.kind === "bool" && spec.loosen !== undefined) {
      const on = spec.loosen === "off-to-on";
      edit = { kind: "set", key, value: on } as PanelEdit;
      file = { [key]: !on } as PanelSettings;
    } else if (spec.kind === "number" && spec.loosen === "lower") {
      edit = { kind: "set", key, value: spec.min } as PanelEdit;
      file = { [key]: spec.max } as PanelSettings;
    }
    if (edit !== undefined) expect(looseningOf(edit, file)).toBeTruthy();
  }
});

test("newWarnings returns only what the edit adds", () => {
  const before = { systemOneEscalation: "reasoning-first" };
  const after = { ...before, systemOneDenialReview: true };
  const added = newWarnings(before, after);
  expect(added).toHaveLength(1);
  expect(added[0]).toContain("systemOneDenialReview");
  expect(newWarnings(after, after)).toEqual([]);
});

const setEdit = (key: PanelKey, value: unknown): PanelEdit =>
  unchecked({ kind: "set", key, value });

test("the panel takes session for model and refuses it for escalationReviewerModel", () => {
  expect(validatePanelEdit(setEdit("model", "session"))).toBeUndefined();
  expect(
    validatePanelEdit(setEdit("escalationReviewerModel", "session")),
  ).toContain("provider/model");
  expect(validatePanelEdit(setEdit("model", "no-slash"))).toBe(
    "model must be session or look like provider/model",
  );
});

test("systemOneEscalation standard to reasoning-first loosens, the reverse does not", () => {
  const edit = (value: string): PanelEdit =>
    setEdit("systemOneEscalation", value);
  expect(
    looseningOf(edit("reasoning-first"), { systemOneEscalation: "standard" }),
  ).toContain("escalation reviewer first");
  expect(
    looseningOf(edit("standard"), { systemOneEscalation: "reasoning-first" }),
  ).toBeUndefined();
});

const STRICTNESS_COPY =
  "More of the reasoning reviewer's allows will then stand although it rated its evidence partial, instead of coming to you. With permissive, you need not have clearly asked for the action.";

test.each<
  readonly [
    ReasoningReviewerAllowStrictness,
    ReasoningReviewerAllowStrictness,
    string | undefined,
  ]
>([
  ["strict", "balanced", STRICTNESS_COPY],
  ["strict", "permissive", STRICTNESS_COPY],
  ["balanced", "permissive", STRICTNESS_COPY],
  ["balanced", "strict", undefined],
  ["permissive", "strict", undefined],
  ["permissive", "balanced", undefined],
  ["strict", "strict", undefined],
])(
  "reasoning reviewer allow strictness %s to %s asks: %p",
  (from, to, expected) => {
    expect(
      looseningOf(setEdit("reasoningReviewerAllowStrictness", to), {
        reasoningReviewerAllowStrictness: from,
      }),
    ).toBe(expected);
  },
);

test("a model with an empty provider or model part is refused for both model keys", () => {
  for (const key of ["model", "escalationReviewerModel"] as const) {
    for (const bad of [
      "a/",
      "/b",
      "a//",
      "nope",
      "a/ ",
      " /b",
      " / ",
      "a/ /b",
      " a/b",
      "a/b ",
    ]) {
      expect(validatePanelEdit(setEdit(key, bad))).toContain("provider/model");
    }
    expect(validatePanelEdit(setEdit(key, "acme/m-1"))).toBeUndefined();
  }
});

test("timeoutMs below the loader's floor is refused with the bound", () => {
  expect(validatePanelEdit(setEdit("timeoutMs", 4999))).toContain("5000");
  expect(validatePanelEdit(setEdit("timeoutMs", 5000))).toBeUndefined();
  expect(validatePanelEdit(setEdit("timeoutMs", 600_001))).toContain("600000");
});

test("the timing bounds come from the loader's own tables", () => {
  expect(PANEL_KEYS.timeoutMs).toMatchObject({
    min: REVIEW_TIMEOUT.timeoutMs[0],
    max: REVIEW_TIMEOUT.timeoutMs[1],
  });
  expect(REVIEW_BUDGET_BOUNDS).toEqual([5_000, 900_000]);
  expect(PANEL_KEYS.reviewBudgetMs).toMatchObject({
    min: 5_000,
    max: 900_000,
    optional: true,
  });
  expect(resolveConfig({ reviewBudgetMs: 1 }).reviewBudgetMs).toBe(5_000);
  expect(resolveConfig({ reviewBudgetMs: 10 ** 9 }).reviewBudgetMs).toBe(
    900_000,
  );
});

test("an unset budget is absent from the resolved settings", () => {
  expect(resolvePanelSettings({}).reviewBudgetMs).toBeUndefined();
  expect(resolvePanelSettings({ reviewBudgetMs: 70000 }).reviewBudgetMs).toBe(
    70000,
  );
});

test("protectedConfigEscalation going off loosens, going on does not", () => {
  const exact =
    "Requests that could change the reviewer's own config will go to the reviewer model instead of to you. A change there can switch protections off.";
  expect(
    looseningOf(setEdit("protectedConfigEscalation", false), {
      protectedConfigEscalation: true,
    }),
  ).toBe(exact);
  expect(
    looseningOf(setEdit("protectedConfigEscalation", true), {
      protectedConfigEscalation: false,
    }),
  ).toBeUndefined();
});

test("audit going off loosens, going on does not", () => {
  expect(looseningOf(setEdit("audit", false), { audit: true })).toContain(
    "no longer be recorded",
  );
  expect(looseningOf(setEdit("audit", true), { audit: false })).toBeUndefined();
});

test("the audit path confirms on every set and removal, not only a loosening", () => {
  const set = confirmationOf(setEdit("auditPath", "/x/audit.jsonl"), {});
  expect(set).toBe(
    "Audit records will go to /x/audit.jsonl; the current file stops receiving them.",
  );
  const unset = confirmationOf(
    { kind: "unset", key: "auditPath" },
    { auditPath: "/x/audit.jsonl" },
  );
  expect(unset).toContain("the default location");
  expect(
    confirmationOf({ kind: "unset", key: "auditPath" }, {}),
  ).toBeUndefined();
  expect(confirmationOf(setEdit("debug", true), {})).toBeUndefined();
});

test("the audit path confirmation names the absolute path the records go to", () => {
  expect(confirmationOf(setEdit("auditPath", "/x/a/../b.jsonl"), {})).toContain(
    "go to /x/b.jsonl;",
  );
  expect(confirmationOf(setEdit("auditPath", "~/b.jsonl"), {})).toContain(
    `go to ${join(homedir(), "b.jsonl")};`,
  );
});

test("the audit path does not confirm a value that is already the current one", () => {
  expect(
    confirmationOf(setEdit("auditPath", "/x/a/../audit.jsonl"), {
      auditPath: "/x/audit.jsonl",
    }),
  ).toBeUndefined();
  expect(
    confirmationOf(setEdit("auditPath", "/x/other.jsonl"), {
      auditPath: "/x/audit.jsonl",
    }),
  ).toContain("go to /x/other.jsonl;");
});

test("auditPath: whitespace and non-text are refused", () => {
  expect(validatePanelEdit(setEdit("auditPath", "   "))).toContain("non-empty");
  expect(validatePanelEdit(setEdit("auditPath", 3))).toContain("non-empty");
});

test("auditPath: an existing device, directory or link is refused; a new path and a regular file are not", () => {
  const directory = mkdtempSync(join(tmpdir(), "audit-path-"));
  try {
    const file = join(directory, "audit.jsonl");
    writeFileSync(file, "");
    const link = join(directory, "link.jsonl");
    symlinkSync(file, link);
    for (const refused of ["/dev/null", directory, link]) {
      expect(validatePanelEdit(setEdit("auditPath", refused))).toContain(
        "not a regular file",
      );
    }
    expect(validatePanelEdit(setEdit("auditPath", file))).toBeUndefined();
    expect(
      validatePanelEdit(setEdit("auditPath", join(directory, "new.jsonl"))),
    ).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true });
  }
});

describe("auditPath is checked where the writer will open it", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "audit-home-"));
    writeFileSync(join(home, "real.jsonl"), "");
    symlinkSync(join(home, "real.jsonl"), join(home, "link"));
    symlinkSync(join(home, "nowhere"), join(home, "dangling"));
    mkdirSync(join(home, "dir"));
    if (process.platform !== "win32") {
      execFileSync("mkfifo", [join(home, "fifo")], { timeout: 5000 });
    }
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  /** The runtime caches the home directory at start, so a `~/` path is checked
   *  in a child process started with HOME set to the temp directory. */
  function problems(values: string[]): (string | null)[] {
    const script = `
      import { validatePanelEdit } from ${JSON.stringify(join(process.cwd(), "src/modules/config/services/panel-settings.ts"))};
      const out = ${JSON.stringify(values)}.map((value) =>
        validatePanelEdit({ kind: "set", key: "auditPath", value }) ?? null);
      console.log(JSON.stringify(out));
    `;
    const text = execFileSync(process.execPath, ["-e", script], {
      env: { ...process.env, HOME: home },
      timeout: 20_000,
      encoding: "utf8",
    });
    return JSON.parse(text.trim().split("\n").at(-1) ?? "[]");
  }
  const problem = (value: string): string | undefined =>
    validatePanelEdit(setEdit("auditPath", value));

  test("a ~/ path is resolved before it is checked", () => {
    const [link, dir, real, fresh, fifo, dangling] = problems([
      "~/link",
      "~/dir",
      "~/real.jsonl",
      "~/new.jsonl",
      "~/fifo",
      "~/dangling",
    ]);
    expect(link).toContain("not a regular file");
    expect(dir).toContain("not a regular file");
    expect(real).toBeNull();
    expect(fresh).toBeNull();
    expect(dangling).toContain("not a regular file");
    if (process.platform !== "win32")
      expect(fifo).toContain("not a regular file");
  });

  test("the home directory itself and relative paths are refused", () => {
    expect(problem("~")).toContain("absolute");
    expect(problem("audit.jsonl")).toContain("absolute");
    expect(problem("./audit.jsonl")).toContain("absolute");
  });

  test("a trailing slash and dot-dot segments are not a way around the check", () => {
    expect(problem(`${home}/real.jsonl/`)).toContain("slash");
    expect(problem(`${home}/dir/../link`)).toContain("not a regular file");
    expect(problem(`${home}/missing/../dir`)).toContain("not a regular file");
  });

  test("a parent that is a file cannot be checked and is refused", () => {
    expect(problem(`${home}/real.jsonl/x`)).toContain("cannot be checked");
  });

  test("a pipe, a socket and a dangling link are refused", async () => {
    if (process.platform !== "win32") {
      expect(problem(join(home, "fifo"))).toContain("not a regular file");
      const socket = join(home, "s.sock");
      const server = createServer();
      await new Promise<void>((done) => server.listen(socket, done));
      try {
        expect(problem(socket)).toContain("not a regular file");
      } finally {
        await new Promise<void>((done) => server.close(() => done()));
      }
    }
    expect(problem(join(home, "dangling"))).toContain("not a regular file");
  });

  test("a link is named as a link", () => {
    expect(problem(join(home, "link"))).toContain("a link");
  });
});

test("the status decoder does not look at the file system", () => {
  const settings = { ...DEFAULTS, auditPath: "/dev/null" };
  expect(decodePanelSettings(settings)).toEqual(settings);
});

test("the menu sections and the table name the same keys, none under a refused root", async () => {
  const { SECTIONS } = await import(
    "../src/ui/permissions-menu-section-list.ts"
  );
  const { TRUST_BOUNDARY_KEYS } = await import(
    "../src/modules/config/services/trust-boundary-keys.ts"
  );
  const rows = SECTIONS.flatMap((section) =>
    section.rows.map((row) => row.key),
  );
  expect([...rows, "protectedConfigEscalation"].sort()).toEqual(
    [...KEYS].sort(),
  );
  expect(rows).not.toContain("protectedConfigEscalation");
  expect(new Set(rows).size).toBe(rows.length);
  for (const key of KEYS) {
    const [first] = PANEL_KEYS[key].path;
    expect(TRUST_BOUNDARY_KEYS.has(first)).toBe(true);
    expect(["policyRules", "actorProfiles", "riskPolicy"]).not.toContain(first);
  }
});

test("the provider travels through the settings as names only", () => {
  const config = resolveConfig({
    systemOneProvider: {
      providerID: "acme",
      modelIDs: ["m-1"],
      apiKeyEnv: "ACME_API_KEY",
    },
  });
  const settings = panelSettingsOf(config);
  expect(settings.systemOneProvider).toEqual({
    providerID: "acme",
    modelIDs: ["m-1"],
    apiKeyEnv: "ACME_API_KEY",
  });
  expect(decodePanelSettings(settings)).toEqual(settings);
});

test("no provider means no provider key, and a malformed one is not decoded", () => {
  expect("systemOneProvider" in panelSettingsOf(resolveConfig({}))).toBe(false);
  expect(
    decodePanelSettings({ ...DEFAULTS, systemOneProvider: "acme" }),
  ).toBeUndefined();
  expect(
    decodePanelSettings({
      ...DEFAULTS,
      systemOneProvider: { providerID: "acme", extra: 1 },
    }),
  ).toBeUndefined();
});
