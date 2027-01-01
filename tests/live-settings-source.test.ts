import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import {
  applyLive,
  ESCALATION_BACKEND_KEYS,
  keptLiveValue,
  LIVE_KEYS,
  type LiveSettings,
  liveSettingsOf,
  MODEL_BACKEND_KEYS,
  overlayLive,
  SYSTEM_ONE_BACKEND_KEYS,
} from "../src/modules/config/models/live-keys.ts";
import { createLiveSettingsSource } from "../src/modules/config/services/live-settings-source.ts";
import { config } from "./helpers.ts";
import {
  DEGRADED_FILE,
  files,
  loadStartup,
  source,
  useLiveSettingsFiles,
  write,
} from "./live-settings-files.ts";

useLiveSettingsFiles();

test("LIVE_KEYS lists the seventeen keys that apply at the next review", () => {
  expect([...LIVE_KEYS]).toEqual([
    "enforcementMode",
    "reviewBudgetMs",
    "debug",
    "configDegraded",
    "confidenceThreshold",
    "systemOneConfidenceThreshold",
    "systemOneReasoningThreshold",
    "systemOneSupportingConfidenceThreshold",
    "systemOneScopeAlignmentThreshold",
    "systemOneIncompleteEvidenceConfidenceThreshold",
    "systemOneEscalation",
    "reasoningReviewerAllowStrictness",
    "systemOneDenialReview",
    "timeoutMs",
    "escalationMode",
    "sessionSteeringStrictness",
    "otherPluginAskStrictness",
  ]);
});

test("the first current() is the startup values and an unchanged file does not reload", () => {
  write(files.globalPath, '{ "enforcementMode": "enforce" }');
  const live = source();
  expect(live.current().enforcementMode).toBe("enforce");
  expect(live.current().enforcementMode).toBe("enforce");
  expect(files.loads).toBe(0);
});

test("an edit between creating the source and the first current() is not missed", () => {
  write(files.globalPath, '{ "enforcementMode": "observe" }');
  const live = source();
  write(files.globalPath, '{ "enforcementMode": "enforce" }');
  expect(live.current().enforcementMode).toBe("enforce");
});

test("a changed global setting is seen on the next current() and reloads once", () => {
  write(files.globalPath, '{ "enforcementMode": "observe", "debug": false }');
  const live = source();
  live.current();
  write(files.globalPath, '{ "enforcementMode": "enforce", "debug": true }');
  expect(live.current()).toMatchObject({
    enforcementMode: "enforce",
    debug: true,
  });
  expect(live.current().enforcementMode).toBe("enforce");
  expect(files.loads).toBe(1);
});

test("a project layer cannot change a live setting", () => {
  write(files.globalPath, '{ "enforcementMode": "observe" }');
  const live = source();
  write(files.projectPath, '{ "enforcementMode": "enforce", "debug": true }');
  expect(live.current()).toMatchObject({
    enforcementMode: "observe",
    debug: false,
  });
});

test("an unset reviewBudgetMs comes back as undefined, not the startup value", () => {
  write(files.globalPath, '{ "reviewBudgetMs": 300000 }');
  const live = source();
  expect(live.current().reviewBudgetMs).toBe(300000);
  write(files.globalPath, "{}");
  const next = live.current();
  expect(next.reviewBudgetMs).toBeUndefined();
  expect("reviewBudgetMs" in next).toBe(true);
});

test("only live keys appear, never a restart key", () => {
  write(files.globalPath, "{}");
  const live = source();
  write(
    files.globalPath,
    '{ "model": "a/b", "audit": false, "timeoutMs": 90000 }',
  );
  expect(live.current().timeoutMs).toBe(90000);
  expect(Object.keys(live.current()).sort()).toEqual([...LIVE_KEYS].sort());
});

test("a malformed global file keeps the last good values, sets configDegraded, and the next valid write clears it", () => {
  write(
    files.globalPath,
    '{ "enforcementMode": "enforce", "reviewBudgetMs": 300000, "debug": true }',
  );
  const live = source();
  expect(live.current().configDegraded).toBeUndefined();
  write(files.globalPath, '{ "enforcementMode": "enforce", ');
  const broken = live.current();
  expect(broken).toMatchObject({
    enforcementMode: "enforce",
    reviewBudgetMs: 300000,
    debug: true,
  });
  expect(broken.configDegraded).toEqual(expect.arrayContaining(DEGRADED_FILE));
  write(files.globalPath, '{ "enforcementMode": "observe" }');
  const fixed = live.current();
  expect(fixed.enforcementMode).toBe("observe");
  expect(fixed.configDegraded).toBeUndefined();
  expect("configDegraded" in fixed).toBe(true);
});

test("an unreadable global file is fail-static as well", () => {
  write(files.globalPath, '{ "enforcementMode": "enforce" }');
  const live = source();
  rmSync(files.globalPath);
  mkdirSync(files.globalPath);
  const broken = live.current();
  expect(broken.enforcementMode).toBe("enforce");
  expect(broken.configDegraded).toEqual(
    expect.arrayContaining(["global config file exists but could not be read"]),
  );
});

test("two malformed edits in a row keep the last good values", () => {
  write(files.globalPath, '{ "enforcementMode": "enforce" }');
  const live = source();
  write(files.globalPath, "{ nope");
  live.current();
  write(files.globalPath, "{ still nope");
  expect(live.current().enforcementMode).toBe("enforce");
});

test("a global file deleted after it was read keeps the last good values and degrades until a file returns", () => {
  write(files.globalPath, '{ "enforcementMode": "enforce", "debug": true }');
  const live = source();
  rmSync(files.globalPath);
  const gone = live.current();
  expect(gone).toMatchObject({ enforcementMode: "enforce", debug: true });
  expect(gone.configDegraded?.[0]).toContain("global config file");
  write(files.globalPath, '{ "enforcementMode": "observe" }');
  const back = live.current();
  expect(back.enforcementMode).toBe("observe");
  expect(back.configDegraded).toBeUndefined();
});

test("files that were absent at startup and stay absent or turn up valid use the loaded values without degrading", () => {
  const live = source();
  write(files.projectPath, "{}");
  write(files.globalPath, '{ "enforcementMode": "enforce" }');
  const next = live.current();
  expect(next.enforcementMode).toBe("enforce");
  expect(next.configDegraded).toBeUndefined();
});

test("an emptied global file is a valid file and returns to the defaults", () => {
  write(files.globalPath, '{ "enforcementMode": "enforce" }');
  const live = source();
  write(files.globalPath, "{}");
  expect(live.current().enforcementMode).toBe("observe");
  expect(live.current().configDegraded).toBeUndefined();
});

test("a project file that turns malformed or is deleted keeps the last good values and degrades", () => {
  write(files.globalPath, '{ "enforcementMode": "observe" }');
  write(files.projectPath, "{}");
  const live = source();
  write(files.globalPath, '{ "enforcementMode": "enforce" }');
  write(files.projectPath, '{ "escalationMode": ');
  const broken = live.current();
  expect(broken.enforcementMode).toBe("observe");
  expect(broken.configDegraded?.join(" ")).toContain("project config file");
  rmSync(files.projectPath);
  const gone = live.current();
  expect(gone.enforcementMode).toBe("observe");
  expect(gone.configDegraded?.join(" ")).toContain("project config file");
  write(files.projectPath, "{}");
  const back = live.current();
  expect(back.enforcementMode).toBe("enforce");
  expect(back.configDegraded).toBeUndefined();
});

test("an invalid value in the global file keeps that key's last good value", () => {
  write(
    files.globalPath,
    '{ "enforcementMode": "enforce", "debug": true, "reviewBudgetMs": 300000 }',
  );
  const live = source();
  write(
    files.globalPath,
    '{ "enforcementMode": "enfrce", "debug": "yes", "reviewBudgetMs": "soon" }',
  );
  const next = live.current();
  expect(next).toMatchObject({
    enforcementMode: "enforce",
    debug: true,
    reviewBudgetMs: 300000,
  });
  expect(next.configDegraded?.join(" ")).toContain("enforcementMode");
});

test("a loader that throws keeps the last good values and degrades", () => {
  write(files.globalPath, '{ "enforcementMode": "enforce" }');
  const startup = loadStartup();
  const live = createLiveSettingsSource(
    () => {
      throw new Error("boom");
    },
    [{ label: "global", path: files.globalPath }],
    () => startup,
  );
  write(files.globalPath, '{ "enforcementMode": "observe" }');
  const next = live.current();
  expect(next.enforcementMode).toBe("enforce");
  expect(next.configDegraded).toEqual(["config could not be reloaded"]);
});

test("applyLive overrides live keys and leaves the rest", () => {
  const base = config({ model: "a/b", enforcementMode: "observe" });
  const live: LiveSettings = {
    ...liveSettingsOf(base),
    enforcementMode: "enforce",
    reviewBudgetMs: 90000,
    configDegraded: ["x"],
  };
  const merged = applyLive(base, live);
  expect(merged).toMatchObject({
    model: "a/b",
    enforcementMode: "enforce",
    reviewBudgetMs: 90000,
    configDegraded: ["x"],
  });
  expect(base.enforcementMode).toBe("observe");
});

test("applyLive deletes an unset key and an explicit undefined never reaches JSON", () => {
  const base = config({ reviewBudgetMs: 70000, configDegraded: ["old"] });
  const merged = applyLive(base, {
    ...liveSettingsOf(base),
    reviewBudgetMs: undefined,
    configDegraded: undefined,
  });
  expect("reviewBudgetMs" in merged).toBe(false);
  expect("configDegraded" in merged).toBe(false);
  expect(JSON.stringify(merged)).not.toContain("undefined");
});

const MISTYPED: readonly [key: string, good: unknown, bad: unknown][] = [
  ["escalationMode", "deny", "Deny"],
  ["confidenceThreshold", 0.9, "0.9"],
  ["systemOneConfidenceThreshold", 0.8, "high"],
  ["systemOneReasoningThreshold", 0.8, null],
  ["systemOneSupportingConfidenceThreshold", 0.6, "0.6"],
  ["systemOneScopeAlignmentThreshold", 0.8, true],
  ["systemOneIncompleteEvidenceConfidenceThreshold", 0.9, [0.9]],
  ["systemOneEscalation", "reasoning-first", "reasoning first"],
  ["systemOneDenialReview", true, "yes"],
  ["timeoutMs", 90000, 90000.5],
  ["reviewBudgetMs", 300000, 60000.5],
];

for (const [key, good, bad] of MISTYPED) {
  test(`a mistyped global ${key} keeps the last good value`, () => {
    write(files.globalPath, JSON.stringify({ [key]: good }));
    const live = source();
    expect(live.current()).toMatchObject({ [key]: good });
    write(files.globalPath, JSON.stringify({ [key]: bad }));
    const next = live.current();
    expect((next as Record<string, unknown>)[key]).toEqual(good);
  });
}

test("a mistyped global escalationMode stays deny and a threshold string stays 0.9", () => {
  write(
    files.globalPath,
    '{ "escalationMode": "deny", "confidenceThreshold": 0.9 }',
  );
  const live = source();
  write(
    files.globalPath,
    '{ "escalationMode": "Deny", "confidenceThreshold": "0.9" }',
  );
  expect(live.current()).toMatchObject({
    escalationMode: "deny",
    confidenceThreshold: 0.9,
  });
});

test("a project threshold raise survives a global edit", () => {
  write(files.globalPath, '{ "confidenceThreshold": 0.6 }');
  const live = source();
  write(files.projectPath, '{ "confidenceThreshold": 0.85 }');
  write(files.globalPath, '{ "confidenceThreshold": 0.7 }');
  expect(live.current().confidenceThreshold).toBe(0.85);
});

test("deleting the project file keeps the raised threshold", () => {
  write(files.globalPath, '{ "confidenceThreshold": 0.6 }');
  write(files.projectPath, '{ "confidenceThreshold": 0.85 }');
  const live = source();
  expect(live.current().confidenceThreshold).toBe(0.85);
  write(files.globalPath, '{ "confidenceThreshold": 0.65 }');
  rmSync(files.projectPath);
  const next = live.current();
  expect(next.confidenceThreshold).toBe(0.85);
  expect(next.configDegraded?.join(" ")).toContain("project config file");
});

test("a mistyped global value never drops below a stricter project value", () => {
  write(
    files.globalPath,
    '{ "confidenceThreshold": 0.6, "escalationMode": "manual" }',
  );
  const live = source();
  write(
    files.projectPath,
    '{ "confidenceThreshold": 0.85, "escalationMode": "deny" }',
  );
  write(
    files.globalPath,
    '{ "confidenceThreshold": "0.6", "escalationMode": "Manual" }',
  );
  expect(live.current()).toMatchObject({
    confidenceThreshold: 0.85,
    escalationMode: "deny",
  });
});

test("a mistyped global threshold keeps a last good value below the default", () => {
  write(files.globalPath, '{ "confidenceThreshold": 0.6 }');
  const live = source();
  write(files.globalPath, '{ "confidenceThreshold": "0.6" }');
  expect(live.current().confidenceThreshold).toBe(0.6);
});

const STRICTNESS_KEYS = [
  "reasoningReviewerAllowStrictness",
  "sessionSteeringStrictness",
  "otherPluginAskStrictness",
] as const;
const INVALID_STRICTNESS_VALUES = ["Strict", null, 3] as const;

describe.each(STRICTNESS_KEYS)("%s", (key) => {
  test("a changed strictness applies at the next review", () => {
    write(files.globalPath, JSON.stringify({ [key]: "balanced" }));
    const live = source();
    expect(live.current()[key]).toBe("balanced");
    write(files.globalPath, JSON.stringify({ [key]: "strict" }));
    expect(live.current()[key]).toBe("strict");
  });

  const STARTUPS: readonly (readonly [string, Record<string, unknown>])[] = [
    ["permissive", { [key]: "permissive" }],
    ["balanced", { [key]: "balanced" }],
    ["without the key", {}],
  ];
  const PROJECTS: readonly (readonly [Record<string, unknown>, string])[] = [
    [{ [key]: "permissive" }, "permissive"],
    [{ [key]: "permissive" }, "balanced"],
  ];
  interface StrictnessCase {
    readonly startup: string;
    readonly raw: Record<string, unknown>;
    readonly invalid: unknown;
    readonly project?: string;
  }
  const CASES: readonly StrictnessCase[] = [
    ...STARTUPS.flatMap(([startup, raw]) =>
      INVALID_STRICTNESS_VALUES.map((invalid) => ({ startup, raw, invalid })),
    ),
    ...PROJECTS.flatMap(([raw, project]) =>
      INVALID_STRICTNESS_VALUES.map((invalid) => ({
        startup: "permissive",
        raw,
        invalid,
        project,
      })),
    ),
  ];

  test.each(
    CASES.map(
      (row) => [row.startup, row.invalid, row.project ?? "none", row] as const,
    ),
  )(
    "an invalid live strictness after %s with %j and project %s becomes strict",
    (_startup, _invalid, _project, row) => {
      write(files.globalPath, JSON.stringify(row.raw));
      const live = source();
      if (row.project !== undefined)
        write(files.projectPath, JSON.stringify({ [key]: row.project }));
      write(files.globalPath, JSON.stringify({ [key]: row.invalid }));
      const next = live.current();
      expect(next[key]).toBe("strict");
      expect(next[key]).toBe(loadStartup()[key]);
    },
  );

  test("an unparsable global file after permissive keeps the last good strictness", () => {
    write(files.globalPath, JSON.stringify({ [key]: "permissive" }));
    const live = source();
    write(files.globalPath, `{ "${key}": `);
    expect(live.current()[key]).toBe("permissive");
  });
});

describe.each(["permissive", "strict"] as const)(
  "removing a %s sessionSteeringStrictness returns to balanced at the next review",
  (before) => {
    test("the next review sees the default", () => {
      write(
        files.globalPath,
        JSON.stringify({ sessionSteeringStrictness: before }),
      );
      const live = source();
      expect(live.current().sessionSteeringStrictness).toBe(before);
      write(files.globalPath, "{}");
      expect(live.current().sessionSteeringStrictness).toBe("balanced");
    });
  },
);

test("a global file that is broken at startup gives the default session steering", () => {
  write(files.globalPath, "{ nope");
  const live = source();
  expect(live.current().sessionSteeringStrictness).toBe("balanced");
});

test("a mistyped global routing value yields to a project value that keeps the hand-off off", () => {
  write(
    files.globalPath,
    '{ "systemOneEscalation": "reasoning-first", "systemOneDenialReview": true }',
  );
  const live = source();
  write(
    files.projectPath,
    '{ "systemOneEscalation": "standard", "systemOneDenialReview": false }',
  );
  write(
    files.globalPath,
    '{ "systemOneEscalation": "x", "systemOneDenialReview": "y" }',
  );
  expect(live.current()).toMatchObject({
    systemOneEscalation: "standard",
    systemOneDenialReview: false,
  });
});

test("every LIVE_KEYS entry reaches the review copy", () => {
  const base = config({});
  const distinct: Record<string, unknown> = {
    enforcementMode: "enforce",
    reviewBudgetMs: 123456,
    debug: true,
    configDegraded: ["x"],
    confidenceThreshold: 0.91,
    systemOneConfidenceThreshold: 0.81,
    systemOneReasoningThreshold: 0.71,
    systemOneSupportingConfidenceThreshold: 0.61,
    systemOneScopeAlignmentThreshold: 0.51,
    systemOneIncompleteEvidenceConfidenceThreshold: 0.92,
    systemOneEscalation: "reasoning-first",
    reasoningReviewerAllowStrictness: "strict",
    systemOneDenialReview: true,
    timeoutMs: 77000,
    escalationMode: "deny",
    sessionSteeringStrictness: "permissive",
    otherPluginAskStrictness: "permissive",
  };
  expect(Object.keys(distinct).sort()).toEqual([...LIVE_KEYS].sort());
  const live = { ...liveSettingsOf(base), ...distinct } as LiveSettings;
  const merged = applyLive(base, live) as unknown as Record<string, unknown>;
  for (const key of LIVE_KEYS) expect(merged[key]).toEqual(distinct[key]);
});

test("overlayLive takes only the named keys and no restart key", () => {
  const startup = config({
    model: "a/b",
    timeoutMs: 30000,
    confidenceThreshold: 0.7,
    escalationMode: "manual",
    systemOneEscalation: "standard",
  });
  const review = config({
    model: "c/d",
    timeoutMs: 90000,
    confidenceThreshold: 0.9,
    escalationMode: "deny",
    systemOneEscalation: "reasoning-first",
  });
  expect(overlayLive(startup, review, MODEL_BACKEND_KEYS)).toMatchObject({
    model: "a/b",
    timeoutMs: 90000,
    confidenceThreshold: 0.9,
    escalationMode: "deny",
    systemOneEscalation: "standard",
  });
  expect(overlayLive(startup, review, ESCALATION_BACKEND_KEYS)).toMatchObject({
    timeoutMs: 30000,
    confidenceThreshold: 0.9,
    escalationMode: "deny",
  });
  expect(overlayLive(startup, review, SYSTEM_ONE_BACKEND_KEYS)).toMatchObject({
    model: "a/b",
    confidenceThreshold: 0.7,
    systemOneEscalation: "reasoning-first",
    timeoutMs: 90000,
  });
});

test("a kept project threshold is clamped to the key's bounds", () => {
  expect(keptLiveValue("confidenceThreshold", 0.9, 5)).toBe(1);
  expect(keptLiveValue("confidenceThreshold", 0.9, -1)).toBe(0.9);
  expect(keptLiveValue("confidenceThreshold", 0.6, 0.85)).toBe(0.85);
});
