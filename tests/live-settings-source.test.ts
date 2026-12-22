import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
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
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import {
  createLiveSettingsSource,
  type LiveSettingsSource,
} from "../src/modules/config/services/live-settings-source.ts";
import {
  globalConfigPath,
  loadResolvedConfig,
  projectConfigPath,
  setGlobalConfigPathForTests,
} from "../src/modules/config/services/loader.ts";
import { config } from "./helpers.ts";

let directory: string;
let globalPath: string;
let projectPath: string;
let loads: number;
let tick: number;

function write(path: string, text: string): void {
  writeFileSync(path, text);
  tick += 5000;
  utimesSync(path, new Date(Date.now() + tick), new Date(Date.now() + tick));
}

function loadStartup(): ReviewerConfig {
  return loadResolvedConfig({}, directory, "unknown", {
    printConfigWarnings: false,
  });
}

function load(): ReviewerConfig {
  loads++;
  return loadStartup();
}

/** Created before the startup load, as the server does. */
function source(): LiveSettingsSource {
  let startup: ReviewerConfig | undefined;
  const live = createLiveSettingsSource(
    load,
    [
      { label: "global", path: globalConfigPath() },
      { label: "project", path: projectConfigPath(directory) },
    ],
    () => startup ?? loadStartup(),
  );
  startup = loadStartup();
  return live;
}

const DEGRADED_FILE = ["global config file is malformed and was ignored"];

let previousWarn: typeof console.warn;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "live-settings-"));
  mkdirSync(join(directory, ".opencode"));
  globalPath = join(directory, "global.jsonc");
  projectPath = projectConfigPath(directory);
  setGlobalConfigPathForTests(globalPath);
  loads = 0;
  tick = 0;
  previousWarn = console.warn;
  console.warn = (): void => {};
});

afterEach(() => {
  console.warn = previousWarn;
  setGlobalConfigPathForTests(undefined);
  rmSync(directory, { recursive: true, force: true });
});

test("LIVE_KEYS lists the fourteen keys that apply at the next review", () => {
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
    "systemOneDenialReview",
    "timeoutMs",
    "escalationMode",
  ]);
});

test("the first current() is the startup values and an unchanged file does not reload", () => {
  write(globalPath, '{ "enforcementMode": "enforce" }');
  const live = source();
  expect(live.current().enforcementMode).toBe("enforce");
  expect(live.current().enforcementMode).toBe("enforce");
  expect(loads).toBe(0);
});

test("an edit between creating the source and the first current() is not missed", () => {
  write(globalPath, '{ "enforcementMode": "observe" }');
  const live = source();
  write(globalPath, '{ "enforcementMode": "enforce" }');
  expect(live.current().enforcementMode).toBe("enforce");
});

test("a changed global setting is seen on the next current() and reloads once", () => {
  write(globalPath, '{ "enforcementMode": "observe", "debug": false }');
  const live = source();
  live.current();
  write(globalPath, '{ "enforcementMode": "enforce", "debug": true }');
  expect(live.current()).toMatchObject({
    enforcementMode: "enforce",
    debug: true,
  });
  expect(live.current().enforcementMode).toBe("enforce");
  expect(loads).toBe(1);
});

test("a project layer cannot change a live setting", () => {
  write(globalPath, '{ "enforcementMode": "observe" }');
  const live = source();
  write(projectPath, '{ "enforcementMode": "enforce", "debug": true }');
  expect(live.current()).toMatchObject({
    enforcementMode: "observe",
    debug: false,
  });
});

test("an unset reviewBudgetMs comes back as undefined, not the startup value", () => {
  write(globalPath, '{ "reviewBudgetMs": 300000 }');
  const live = source();
  expect(live.current().reviewBudgetMs).toBe(300000);
  write(globalPath, "{}");
  const next = live.current();
  expect(next.reviewBudgetMs).toBeUndefined();
  expect("reviewBudgetMs" in next).toBe(true);
});

test("only live keys appear, never a restart key", () => {
  write(globalPath, "{}");
  const live = source();
  write(globalPath, '{ "model": "a/b", "audit": false, "timeoutMs": 90000 }');
  expect(live.current().timeoutMs).toBe(90000);
  expect(Object.keys(live.current()).sort()).toEqual([...LIVE_KEYS].sort());
});

test("a malformed global file keeps the last good values, sets configDegraded, and the next valid write clears it", () => {
  write(
    globalPath,
    '{ "enforcementMode": "enforce", "reviewBudgetMs": 300000, "debug": true }',
  );
  const live = source();
  expect(live.current().configDegraded).toBeUndefined();
  write(globalPath, '{ "enforcementMode": "enforce", ');
  const broken = live.current();
  expect(broken).toMatchObject({
    enforcementMode: "enforce",
    reviewBudgetMs: 300000,
    debug: true,
  });
  expect(broken.configDegraded).toEqual(expect.arrayContaining(DEGRADED_FILE));
  write(globalPath, '{ "enforcementMode": "observe" }');
  const fixed = live.current();
  expect(fixed.enforcementMode).toBe("observe");
  expect(fixed.configDegraded).toBeUndefined();
  expect("configDegraded" in fixed).toBe(true);
});

test("an unreadable global file is fail-static as well", () => {
  write(globalPath, '{ "enforcementMode": "enforce" }');
  const live = source();
  rmSync(globalPath);
  mkdirSync(globalPath);
  const broken = live.current();
  expect(broken.enforcementMode).toBe("enforce");
  expect(broken.configDegraded).toEqual(
    expect.arrayContaining(["global config file exists but could not be read"]),
  );
});

test("two malformed edits in a row keep the last good values", () => {
  write(globalPath, '{ "enforcementMode": "enforce" }');
  const live = source();
  write(globalPath, "{ nope");
  live.current();
  write(globalPath, "{ still nope");
  expect(live.current().enforcementMode).toBe("enforce");
});

test("a global file deleted after it was read keeps the last good values and degrades until a file returns", () => {
  write(globalPath, '{ "enforcementMode": "enforce", "debug": true }');
  const live = source();
  rmSync(globalPath);
  const gone = live.current();
  expect(gone).toMatchObject({ enforcementMode: "enforce", debug: true });
  expect(gone.configDegraded?.[0]).toContain("global config file");
  write(globalPath, '{ "enforcementMode": "observe" }');
  const back = live.current();
  expect(back.enforcementMode).toBe("observe");
  expect(back.configDegraded).toBeUndefined();
});

test("files that were absent at startup and stay absent or turn up valid use the loaded values without degrading", () => {
  const live = source();
  write(projectPath, "{}");
  write(globalPath, '{ "enforcementMode": "enforce" }');
  const next = live.current();
  expect(next.enforcementMode).toBe("enforce");
  expect(next.configDegraded).toBeUndefined();
});

test("an emptied global file is a valid file and returns to the defaults", () => {
  write(globalPath, '{ "enforcementMode": "enforce" }');
  const live = source();
  write(globalPath, "{}");
  expect(live.current().enforcementMode).toBe("observe");
  expect(live.current().configDegraded).toBeUndefined();
});

test("a project file that turns malformed or is deleted keeps the last good values and degrades", () => {
  write(globalPath, '{ "enforcementMode": "observe" }');
  write(projectPath, "{}");
  const live = source();
  write(globalPath, '{ "enforcementMode": "enforce" }');
  write(projectPath, '{ "escalationMode": ');
  const broken = live.current();
  expect(broken.enforcementMode).toBe("observe");
  expect(broken.configDegraded?.join(" ")).toContain("project config file");
  rmSync(projectPath);
  const gone = live.current();
  expect(gone.enforcementMode).toBe("observe");
  expect(gone.configDegraded?.join(" ")).toContain("project config file");
  write(projectPath, "{}");
  const back = live.current();
  expect(back.enforcementMode).toBe("enforce");
  expect(back.configDegraded).toBeUndefined();
});

test("an invalid value in the global file keeps that key's last good value", () => {
  write(
    globalPath,
    '{ "enforcementMode": "enforce", "debug": true, "reviewBudgetMs": 300000 }',
  );
  const live = source();
  write(
    globalPath,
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
  write(globalPath, '{ "enforcementMode": "enforce" }');
  const startup = loadStartup();
  const live = createLiveSettingsSource(
    () => {
      throw new Error("boom");
    },
    [{ label: "global", path: globalPath }],
    () => startup,
  );
  write(globalPath, '{ "enforcementMode": "observe" }');
  const next = live.current();
  expect(next.enforcementMode).toBe("enforce");
  expect(next.configDegraded).toEqual(["config could not be reloaded"]);
});

const INVALID_MODEL = "global config model is invalid and was ignored";
const RESTART =
  "the model was invalid when OpenCode started; restart OpenCode to use the corrected one";

test("a model invalid at startup keeps the run degraded after the file is fixed, across later reloads", () => {
  write(globalPath, '{ "model": "a/" }');
  const live = source();
  expect(live.current().configDegraded).toEqual([INVALID_MODEL]);
  write(globalPath, '{ "model": "nope" }');
  expect(live.current().configDegraded).toEqual([INVALID_MODEL]);
  write(globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toEqual([RESTART]);
  expect(live.lastPublished?.().configDegraded).toEqual([RESTART]);
  write(globalPath, '{ "model": "a/b", "debug": true }');
  expect(live.current()).toMatchObject({
    debug: true,
    configDegraded: [RESTART],
  });
  write(globalPath, '{ "model": "a/" }');
  expect(live.current().configDegraded).toEqual([INVALID_MODEL]);
});

test.each([
  ["removed", "{}"],
  ["set to the default", JSON.stringify({ model: DEFAULT_CONFIG.model })],
])("a model invalid at startup and then %s needs no restart", (_name, text) => {
  write(globalPath, '{ "model": "a/" }');
  const live = source();
  write(globalPath, text);
  expect(live.current().configDegraded).toBeUndefined();
  write(globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toEqual([RESTART]);
});

test("a deleted file does not count as a removed model", () => {
  write(globalPath, '{ "model": "a/" }');
  const live = source();
  rmSync(globalPath);
  expect(live.current().configDegraded).toContain(INVALID_MODEL);
});

test("the restart entry joins the lost-file and other degraded entries", () => {
  write(globalPath, '{ "model": "a/" }');
  const live = source();
  write(globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toEqual([RESTART]);
  write(globalPath, "{ nope");
  const broken = live.current().configDegraded ?? [];
  expect(broken).toHaveLength(3);
  expect(broken).toEqual(expect.arrayContaining([...DEGRADED_FILE, RESTART]));
  rmSync(globalPath);
  const gone = live.current().configDegraded ?? [];
  expect(gone).toHaveLength(2);
  expect(gone).toContain(RESTART);
  write(globalPath, '{ "model": "a/b", "escalationMode": "DENY" }');
  expect(live.current().configDegraded).toEqual([
    'global config escalationMode "DENY" is invalid and was ignored',
    RESTART,
  ]);
  write(globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toEqual([RESTART]);
});

/** A live source whose loader throws while `failing.now` is set. */
function failingSource(): {
  live: LiveSettingsSource;
  failing: { now: boolean };
} {
  const failing = { now: false };
  const startup = loadStartup();
  const live = createLiveSettingsSource(
    () => {
      if (failing.now) throw new Error("no");
      return load();
    },
    [{ label: "global", path: globalPath }],
    () => startup,
  );
  return { live, failing };
}

test("the restart entry survives a reload that throws", () => {
  write(globalPath, '{ "model": "a/" }');
  const { live, failing } = failingSource();
  write(globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toEqual([RESTART]);
  failing.now = true;
  write(globalPath, '{ "model": "a/b", "debug": true }');
  expect(live.current().configDegraded).toEqual([
    "config could not be reloaded",
    RESTART,
  ]);
});

const invalidModelIn = (live: LiveSettingsSource): number =>
  (live.current().configDegraded ?? []).filter(
    (entry) => entry === INVALID_MODEL,
  ).length;

for (const startupModel of ["a/b", "a/"]) {
  describe(`an invalid model, OpenCode started with ${startupModel}`, () => {
    beforeEach(() => {
      write(globalPath, JSON.stringify({ model: startupModel }));
    });

    test.each([
      ["malformed", (): void => write(globalPath, "{ nope")],
      ["deleted", (): void => rmSync(globalPath)],
      [
        "unreadable",
        (): void => {
          rmSync(globalPath);
          mkdirSync(globalPath);
        },
      ],
    ])("stays reported once the file is %s", (_name, lose) => {
      const live = source();
      write(globalPath, '{ "model": "b/" }');
      expect(live.current().configDegraded).toEqual([INVALID_MODEL]);
      lose();
      expect(invalidModelIn(live)).toBe(1);
      expect(live.current().configDegraded?.length).toBeGreaterThan(1);
      write(projectPath, "{}");
      expect(invalidModelIn(live)).toBe(1);
    });

    test("stays reported when the next load throws", () => {
      const { live, failing } = failingSource();
      write(globalPath, '{ "model": "b/" }');
      expect(invalidModelIn(live)).toBe(1);
      failing.now = true;
      write(globalPath, '{ "model": "a/b" }');
      expect(live.current().configDegraded).toEqual([
        "config could not be reloaded",
        INVALID_MODEL,
      ]);
    });
  });
}

test("a valid model clears the entry after the file was lost", () => {
  write(globalPath, '{ "model": "a/b" }');
  const live = source();
  write(globalPath, '{ "model": "a/" }');
  live.current();
  write(globalPath, "{ nope");
  live.current();
  write(globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toBeUndefined();
});

test("while the project file is lost, the model follows the global file", () => {
  write(globalPath, '{ "model": "a/b" }');
  write(projectPath, "{}");
  const live = source();
  rmSync(projectPath);
  expect(invalidModelIn(live)).toBe(0);
  write(globalPath, '{ "model": "a/" }');
  expect(invalidModelIn(live)).toBe(1);
  write(globalPath, "{ nope");
  expect(invalidModelIn(live)).toBe(1);
  write(globalPath, '{ "model": "a/b" }');
  expect(invalidModelIn(live)).toBe(0);
  write(globalPath, "{ nope");
  expect(invalidModelIn(live)).toBe(0);
});

test("a lost project file needs no restart when the global file gives the running model", () => {
  write(globalPath, '{ "model": "a/" }');
  write(projectPath, "{}");
  const live = source();
  rmSync(projectPath);
  write(globalPath, "{}");
  const entries = live.current().configDegraded ?? [];
  expect(entries).toHaveLength(1);
  expect(entries[0]).toContain("project config file");
  write(globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toContain(RESTART);
});

test("a global file that turned up while the project file was lost degrades when it is deleted", () => {
  write(projectPath, "{}");
  const live = source();
  rmSync(projectPath);
  write(globalPath, '{ "model": "a/" }');
  live.current();
  rmSync(globalPath);
  expect(live.current().configDegraded?.join(" ")).toContain(
    "global config file",
  );
  expect(invalidModelIn(live)).toBe(1);
});

test("an invalid trusted inline model at startup is kept as well", () => {
  write(globalPath, "{}");
  const startup = loadResolvedConfig({ model: "a/" }, directory, "trusted");
  const live = createLiveSettingsSource(
    load,
    [{ label: "global", path: globalPath }],
    () => startup,
  );
  write(globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toEqual([RESTART]);
});

test("a model broken and fixed after a valid startup clears", () => {
  write(globalPath, '{ "model": "a/b" }');
  const live = source();
  write(globalPath, '{ "model": "a/" }');
  expect(live.current().configDegraded).toEqual([INVALID_MODEL]);
  write(globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toBeUndefined();
});

test.each([
  { escalationMode: "DENY" },
  { policyRules: [{ id: "" }] },
  { escalationReviewer: { model: "a/" } },
  { systemOneProvider: null },
])("%j at startup clears once fixed", (raw) => {
  write(globalPath, JSON.stringify(raw));
  const live = source();
  expect(live.current().configDegraded).toHaveLength(1);
  write(globalPath, "{}");
  expect(live.current().configDegraded).toBeUndefined();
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
    write(globalPath, JSON.stringify({ [key]: good }));
    const live = source();
    expect(live.current()).toMatchObject({ [key]: good });
    write(globalPath, JSON.stringify({ [key]: bad }));
    const next = live.current();
    expect((next as Record<string, unknown>)[key]).toEqual(good);
  });
}

test("a mistyped global escalationMode stays deny and a threshold string stays 0.9", () => {
  write(globalPath, '{ "escalationMode": "deny", "confidenceThreshold": 0.9 }');
  const live = source();
  write(
    globalPath,
    '{ "escalationMode": "Deny", "confidenceThreshold": "0.9" }',
  );
  expect(live.current()).toMatchObject({
    escalationMode: "deny",
    confidenceThreshold: 0.9,
  });
});

test("a project threshold raise survives a global edit", () => {
  write(globalPath, '{ "confidenceThreshold": 0.6 }');
  const live = source();
  write(projectPath, '{ "confidenceThreshold": 0.85 }');
  write(globalPath, '{ "confidenceThreshold": 0.7 }');
  expect(live.current().confidenceThreshold).toBe(0.85);
});

test("deleting the project file keeps the raised threshold", () => {
  write(globalPath, '{ "confidenceThreshold": 0.6 }');
  write(projectPath, '{ "confidenceThreshold": 0.85 }');
  const live = source();
  expect(live.current().confidenceThreshold).toBe(0.85);
  write(globalPath, '{ "confidenceThreshold": 0.65 }');
  rmSync(projectPath);
  const next = live.current();
  expect(next.confidenceThreshold).toBe(0.85);
  expect(next.configDegraded?.join(" ")).toContain("project config file");
});

test("a mistyped global value never drops below a stricter project value", () => {
  write(
    globalPath,
    '{ "confidenceThreshold": 0.6, "escalationMode": "manual" }',
  );
  const live = source();
  write(
    projectPath,
    '{ "confidenceThreshold": 0.85, "escalationMode": "deny" }',
  );
  write(
    globalPath,
    '{ "confidenceThreshold": "0.6", "escalationMode": "Manual" }',
  );
  expect(live.current()).toMatchObject({
    confidenceThreshold: 0.85,
    escalationMode: "deny",
  });
});

test("a mistyped global threshold keeps a last good value below the default", () => {
  write(globalPath, '{ "confidenceThreshold": 0.6 }');
  const live = source();
  write(globalPath, '{ "confidenceThreshold": "0.6" }');
  expect(live.current().confidenceThreshold).toBe(0.6);
});

test("a mistyped global routing value yields to a project value that keeps the hand-off off", () => {
  write(
    globalPath,
    '{ "systemOneEscalation": "reasoning-first", "systemOneDenialReview": true }',
  );
  const live = source();
  write(
    projectPath,
    '{ "systemOneEscalation": "standard", "systemOneDenialReview": false }',
  );
  write(
    globalPath,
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
    systemOneDenialReview: true,
    timeoutMs: 77000,
    escalationMode: "deny",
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
