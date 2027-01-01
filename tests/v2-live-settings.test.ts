import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  reviewConfig,
  reviewConfigHash,
} from "../src/adapters/opencode/v2/review-config.ts";
import { DEFAULT_EMERGENCY_BRAKE } from "../src/kernel/emergency-brake-settings.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import {
  applyLive,
  type LiveSettings,
  liveSettingsOf,
} from "../src/modules/config/models/live-keys.ts";
import {
  resolveConfig,
  reviewBudgetMs,
} from "../src/modules/config/services/config.ts";
import {
  createLiveSettingsSource,
  type LiveSettingsSource,
} from "../src/modules/config/services/live-settings-source.ts";
import {
  loadResolvedConfig,
  projectConfigPath,
  setGlobalConfigPathForTests,
} from "../src/modules/config/services/loader.ts";
import { evaluatePolicy } from "../src/modules/policy/policy-engine.ts";
import type { ReviewUiStatus } from "../src/modules/status/models/ui-protocol.ts";
import { decision } from "./helpers.ts";
import { until } from "./poll-until.ts";
import { captureWarnings, tempDir } from "./trust-hardening/trust-fixtures.ts";
import {
  type FixtureOptions,
  lifecycle,
  type ServerFixture,
} from "./v2-server-fixture.ts";

const { start, held, release, quietErrors } = lifecycle();

/** The model the fixture's session runs on. It reviews when a file sets no
 *  `model`. */
const MAIN_MODEL = "fixture/model-a";

type LiveChange = Partial<
  Omit<LiveSettings, "reviewBudgetMs" | "configDegraded">
> & {
  reviewBudgetMs?: number | undefined;
  configDegraded?: string[] | undefined;
};

/** The audit records once `count` have been written (the writer runs after the hook). */
async function auditRecords(
  harness: ServerFixture,
  count: number,
): Promise<Record<string, unknown>[]> {
  let records: Record<string, unknown>[] = [];
  await until(async () => {
    records = await harness.records().catch(() => []);
    return records.length >= count;
  }, "audit records");
  return records;
}

/** A live source the test edits between reviews. */
function editable(startup: Partial<ReviewerConfig>): {
  source: LiveSettingsSource;
  set: (change: LiveChange) => void;
  options: FixtureOptions;
} {
  let live = liveSettingsOf({ ...resolveConfig({}), ...startup });
  const source = { current: (): LiveSettings => live };
  return {
    source,
    set: (change: LiveChange): void => {
      live = { ...live, ...change };
    },
    options: { config: startup, liveSettings: source },
  };
}

const DENY_RULE: Partial<ReviewerConfig> = {
  policyRules: [
    {
      id: "always-deny",
      source: "global",
      effect: "deny",
      reason: "rule says deny",
      when: { always: true },
    },
  ],
};

test("an enforcementMode changed between two reviews applies to the second", async () => {
  const live = editable({ enforcementMode: "observe", ...DENY_RULE });
  const harness = await start(live.options);
  const first = harness.input();
  await harness.evaluate(first);
  expect(first.effect).toBe("allow");
  live.set({ enforcementMode: "enforce" });
  const second = harness.input();
  await harness.evaluate(second);
  expect(second.effect).toBe("deny");
});

const INVALID_MODE = "global config escalationMode is invalid and was ignored";

test("a review in flight keeps its config when the file changes mid-review", async () => {
  const live = editable({
    configDegraded: [INVALID_MODE],
  });
  const harness = await start({ ...live.options, delay: held() });
  const input = harness.input();
  const work = harness.evaluate(input);
  await harness.started(1);
  live.set({ configDegraded: undefined });
  release();
  await work;
  expect(input.effect).toBe("ask");
  const next = harness.input();
  await harness.evaluate(next);
  expect(next.effect).toBe("allow");
  const [first, second] = await auditRecords(harness, 2);
  expect(first?.effectiveConfigHash).not.toBe(second?.effectiveConfigHash);
});

test("a failure to build the review config falls back to the last published live values, not the startup ones", async () => {
  quietErrors();
  const startup = resolveConfig({ escalationMode: "manual" });
  const published = {
    ...liveSettingsOf(startup),
    escalationMode: "deny",
  } as LiveSettings;
  const harness = await start({
    config: { escalationMode: "manual" },
    liveSettings: {
      current: (): LiveSettings => {
        throw new Error("live settings unreadable");
      },
      lastPublished: (): LiveSettings => published,
    },
  });
  const input = harness.input();
  await harness.evaluate(input);
  expect(input.effect).toBe("deny");
  expect(harness.reviews()).toBe(0);
});

test("a failure to read the live settings fails the review safe instead of rejecting the hook", async () => {
  quietErrors();
  const harness = await start({
    config: { escalationMode: "deny" },
    liveSettings: {
      current: (): LiveSettings => {
        throw new Error("live settings unreadable");
      },
    },
  });
  const input = harness.input();
  await harness.evaluate(input);
  expect(input.effect).toBe("deny");
  expect(harness.reviews()).toBe(0);
  const [record] = await auditRecords(harness, 1);
  expect(record).toMatchObject({
    outcome: "deny",
    decisionSource: "failure-safe",
  });
});

interface Seen {
  effect: string | undefined;
  reviews: number;
  record: Record<string, unknown> | undefined;
  shown: unknown;
}

/** The global file is replaced, deleted, made unreadable, or rewritten while the
 *  load throws. */
type FileStep =
  | Record<string, unknown>
  | "malformed"
  | "unreadable"
  | "deleted"
  | "load-throws";

/** The same for the project file. */
interface ProjectStep {
  projectFile: FileStep;
}

function isProjectStep(step: FileStep | ProjectStep): step is ProjectStep {
  return typeof step === "object" && "projectFile" in step;
}

const FILE_TEXT = { malformed: "{ nope", "load-throws": "{}" } as const;

function applyStep(path: string, step: FileStep): void {
  rmSync(path, { recursive: true, force: true });
  if (step === "unreadable") mkdirSync(path);
  else if (step !== "deleted")
    writeFileSync(
      path,
      typeof step === "string" ? FILE_TEXT[step] : JSON.stringify(step),
    );
}

function seenPerModel(models: readonly string[]): Promise<Seen[]> {
  return seenPerStep(models.map((model) => ({ model })));
}

/** What a request gives with the files as each of `steps` leaves them: `atStart`
 *  and the first step are there at startup, the others are edits of the same
 *  session. The model approves unless `result` says otherwise. */
async function seenPerStep(
  steps: readonly (FileStep | ProjectStep)[],
  {
    command = "printf safe",
    atStart,
    result,
  }: {
    command?: string;
    atStart?: ProjectStep;
    result?: ReviewExecutionResult;
  } = {},
): Promise<Seen[]> {
  const directory = tempDir("v2-model-fix-");
  const path = join(directory, "global.jsonc");
  const projectPath = projectConfigPath(directory);
  mkdirSync(dirname(projectPath));
  const apply = (step: FileStep | ProjectStep): void =>
    isProjectStep(step)
      ? applyStep(projectPath, step.projectFile)
      : applyStep(path, step);
  const { restore } = captureWarnings();
  setGlobalConfigPathForTests(path);
  let failing = false;
  try {
    if (atStart) apply(atStart);
    apply(steps[0] ?? "malformed");
    const load = (): ReviewerConfig => {
      if (failing) throw new Error("load failed");
      return loadResolvedConfig({}, directory);
    };
    const startup = load();
    const statuses: Pick<ReviewUiStatus, "model" | "variant">[] = [];
    const harness = await start({
      config: startup,
      liveSettings: createLiveSettingsSource(
        load,
        [
          { label: "global", path },
          { label: "project", path: projectPath },
        ],
        () => startup,
      ),
      sessionModel: MAIN_MODEL,
      ...(result && { result }),
      emit: async (name: string, payload: unknown): Promise<void> => {
        if (name === "review.updated")
          statuses.push((payload as { status: (typeof statuses)[0] }).status);
      },
    });
    const seen: Seen[] = [];
    for (const [index, step] of steps.entries()) {
      if (index > 0) apply(step);
      failing = step === "load-throws";
      const input = { ...harness.input(), metadata: { command } };
      await harness.evaluate(input);
      const records = await auditRecords(harness, index + 1);
      await until(() => statuses.length >= 2, "both statuses");
      seen.push({
        effect: input.effect,
        reviews: harness.reviews(),
        record: records[index],
        shown: statuses
          .splice(0)
          .map((status) => `${status.model} / ${status.variant}`),
      });
    }
    return seen;
  } finally {
    restore();
    setGlobalConfigPathForTests(undefined);
    rmSync(directory, { recursive: true, force: true });
  }
}

const NOT_SHOWN = ["no model / none", "no model / none"];

test("a model invalid at startup is never reviewed for, before or after the file is fixed", async () => {
  const [broken, fixed] = await seenPerModel(["a/", "corrected/model"]);
  for (const seen of [broken, fixed]) {
    expect(seen).toMatchObject({
      effect: "ask",
      reviews: 0,
      shown: NOT_SHOWN,
      record: { decisionSource: "failure-safe" },
    });
    expect(seen?.record).not.toHaveProperty("reviewerModel");
  }
  expect(broken?.record?.reason).toContain("model is invalid");
  expect(fixed?.record?.reason).toContain("restart OpenCode");
});

test("a running session whose file gets an invalid model asks until it is fixed", async () => {
  const [valid, broken, fixed] = await seenPerModel(["a/b", "a/", "a/b"]);
  const shown = ["a/b / medium", "a/b / medium"];
  const record = { reviewerModel: "a/b" };
  expect(valid).toMatchObject({ effect: "allow", reviews: 1, shown, record });
  expect(broken).toMatchObject({ effect: "ask", reviews: 1, shown: NOT_SHOWN });
  expect(broken?.record).not.toHaveProperty("reviewerModel");
  expect(fixed).toMatchObject({ effect: "allow", reviews: 2, shown, record });
});

test("an invalid model still keeps the reviewer off once the file is lost or cannot be loaded", async () => {
  const seen = await seenPerStep([
    { model: "a/b" },
    { model: "a/" },
    "malformed",
    "deleted",
    { model: "bad" },
    "load-throws",
    { model: "a/b" },
  ]);
  expect(seen.map(({ effect, reviews }) => [effect, reviews])).toEqual([
    ["allow", 1],
    ["ask", 1],
    ["ask", 1],
    ["ask", 1],
    ["ask", 1],
    ["ask", 1],
    ["allow", 2],
  ]);
  for (const { shown, record } of seen.slice(1, -1)) {
    expect(shown).toEqual(NOT_SHOWN);
    expect(record?.reason).toContain("No model reviewed this request");
  }
  const reasons = seen.map(({ record }) => record?.reason);
  expect(reasons[2]).toContain("file is malformed");
  for (const index of [1, 3, 4, 5])
    expect(reasons[index]).toContain("model is invalid");
});

const effects = (seen: readonly Seen[]): unknown[] =>
  seen.map(({ effect, reviews }) => [effect, reviews]);

test("a deny rule that was invalid at startup keeps approval off after it is fixed", async () => {
  const [rule] = DENY_RULE.policyRules ?? [];
  const seen = await seenPerStep([
    { enforcementMode: "enforce", policyRules: [{ ...rule, effect: "dney" }] },
    { enforcementMode: "enforce", policyRules: [rule] },
    { enforcementMode: "enforce", policyRules: [rule], debug: false },
    { enforcementMode: "enforce" },
  ]);
  expect(effects(seen)).toEqual([
    ["ask", 1],
    ["ask", 2],
    ["ask", 3],
    ["allow", 4],
  ]);
  expect(seen[1]?.record?.reason).toContain(
    "Restart OpenCode to restore auto-approval.",
  );
  expect(seen[1]?.record?.reason).toContain(
    "policyRules was invalid when OpenCode started; restart OpenCode",
  );
});

test("an allow rule that had an unrecognised key at startup keeps approval off after it is fixed", async () => {
  const rule = { ...DENY_RULE.policyRules?.[0], effect: "allow" };
  const seen = await seenPerStep([
    {
      enforcementMode: "enforce",
      policyRules: [{ ...rule, description: "text" }],
    },
    { enforcementMode: "enforce", policyRules: [rule] },
    { enforcementMode: "enforce" },
  ]);
  expect(effects(seen)).toEqual([
    ["ask", 1],
    ["ask", 2],
    ["allow", 3],
  ]);
  expect(seen[1]?.record?.reason).toContain(
    "policyRules was invalid when OpenCode started; restart OpenCode",
  );
});

for (const broken of ["malformed", "unreadable"] as const) {
  test(`a global file ${broken} at startup keeps the reviewer off until its values are the loaded ones`, async () => {
    const seen = await seenPerStep([
      broken,
      { model: "a/b" },
      { policyRules: DENY_RULE.policyRules },
      "deleted",
      {},
    ]);
    expect(effects(seen)).toEqual([
      ["ask", 0],
      ["ask", 0],
      ["ask", 0],
      ["ask", 0],
      ["allow", 1],
    ]);
    for (const { shown, record } of seen.slice(0, -1)) {
      expect(shown).toEqual(NOT_SHOWN);
      expect(record).not.toHaveProperty("reviewerModel");
      expect(record?.reason).toContain("No model reviewed this request");
    }
    expect(seen[1]?.record?.reason).toContain("restart OpenCode");
  });

  test(`a global file that turns ${broken} while running keeps the reviewer off until it is fixed`, async () => {
    const good = { model: "a/b", escalationMode: "deny" };
    const seen = await seenPerStep([good, broken, broken, good]);
    expect(effects(seen)).toEqual([
      ["allow", 1],
      ["deny", 1],
      ["deny", 1],
      ["allow", 2],
    ]);
    expect(seen[1]?.shown).toEqual(NOT_SHOWN);
    expect(seen[1]?.record?.reason).toContain("Fix the global config file");
  });
}

test("a global file deleted while running still gets reviews, without approval", async () => {
  const seen = await seenPerStep([{ model: "a/b" }, "deleted"]);
  expect(effects(seen)).toEqual([
    ["allow", 1],
    ["ask", 2],
  ]);
});

describe.each(["deleted", "malformed"] as const)(
  "a project file %s after an unusable startup was settled",
  (lost) => {
    const [rule] = DENY_RULE.policyRules ?? [];
    const projectFile = {
      policyRules: [{ ...rule, when: { deletion: true } }],
    };
    const steps = [
      "malformed",
      {},
      { projectFile: lost },
      { variant: "high" },
      {},
      { projectFile },
    ] as const;

    test("still gets reviews, without approval, until the global file differs", async () => {
      const seen = await seenPerStep(steps, { atStart: { projectFile } });
      expect(effects(seen)).toEqual([
        ["ask", 0],
        ["allow", 1],
        ["ask", 2],
        ["ask", 2],
        ["ask", 3],
        ["allow", 4],
      ]);
      for (const { record } of seen.slice(2, -1))
        expect(record?.reason).toContain("project config file is missing");
      expect(seen[2]?.record?.reason).toContain("Automatic approval");
      expect(seen[3]?.record?.reason).toContain("No model reviewed");
    });

    test("leaves a denial by the model in force", async () => {
      const seen = await seenPerStep(steps.slice(0, 3), {
        atStart: { projectFile },
        result: {
          kind: "deny",
          reason: "no",
          decision: decision("deny"),
          decisionSource: "llm-reviewer",
        },
      });
      expect(effects(seen)).toEqual([
        ["ask", 0],
        ["deny", 1],
        ["deny", 2],
      ]);
    });
  },
);

test.each([
  ["rm -rf /", "emergency-brake"],
  ["printf safe", "deterministic-policy"],
])(
  "with a malformed global file %j is still denied by the %s",
  async (command, source) => {
    const seen = await seenPerStep(
      [{ enforcementMode: "enforce", ...DENY_RULE }, "malformed"],
      { command },
    );
    expect(effects(seen)).toEqual([
      ["deny", 0],
      ["deny", 0],
    ]);
    expect(seen[1]?.record).toMatchObject({ decisionSource: source });
    expect(seen[1]?.record?.reason).not.toContain("No model reviewed");
  },
);

test.each([
  "global config model is invalid and was ignored",
  "global config file is malformed and was ignored",
  "global config file exists but could not be read",
  "the global config file was unusable when OpenCode started; restart OpenCode to load the current config",
])("the status RPC names no reviewer while %j applies", async (entry) => {
  const live = editable({ model: "a/b", variant: "high" });
  const harness = await start(live.options);
  expect(await harness.rpc.status()).toMatchObject({
    model: "a/b",
    variant: "high",
  });
  live.set({ configDegraded: [entry] });
  expect(await harness.rpc.status()).toMatchObject({
    model: "no model",
    variant: "none",
    settings: { model: "a/b" },
  });
});

test("the audit hash is the same for two reviews of one config and differs after a change", async () => {
  const live = editable({ enforcementMode: "observe" });
  const harness = await start(live.options);
  await harness.evaluate(harness.input());
  await harness.evaluate(harness.input());
  live.set({ enforcementMode: "enforce" });
  await harness.evaluate(harness.input());
  const hashes = (await auditRecords(harness, 3)).map(
    (record) => record.effectiveConfigHash,
  );
  expect(hashes[0]).toBe(hashes[1]);
  expect(hashes[2]).not.toBe(hashes[0]);
});

test("the status RPC reports the live value on every call", async () => {
  const live = editable({});
  const harness = await start(live.options);
  const before = await harness.rpc.status();
  expect(before.configDegraded).toEqual([]);
  live.set({
    configDegraded: ["global config file is malformed and was ignored"],
  });
  const after = await harness.rpc.status();
  expect(after.configDegraded).toEqual([
    "global config file is malformed and was ignored",
  ]);
  expect(after.effectiveConfigHash).not.toBe(before.effectiveConfigHash);
  live.set({ configDegraded: undefined });
  expect((await harness.rpc.status()).effectiveConfigHash).toBe(
    before.effectiveConfigHash,
  );
});

test("clearing configDegraded and unsetting reviewBudgetMs reach the review copy", async () => {
  const statuses: number[] = [];
  const live = editable({
    configDegraded: [INVALID_MODE],
    reviewBudgetMs: 5000,
  });
  const harness = await start({
    ...live.options,
    result: {
      kind: "allow",
      reason: "ok",
      decision: decision("allow"),
      decisionSource: "llm-reviewer",
    },
    emit: async (name: string, payload: unknown): Promise<void> => {
      if (name !== "review.updated") return;
      const status = (
        payload as { status: { phase: string; timeoutMs?: number } }
      ).status;
      if (status.phase === "reviewing" && status.timeoutMs !== undefined)
        statuses.push(status.timeoutMs);
    },
  });
  const first = harness.input();
  await harness.evaluate(first);
  expect(first.effect).toBe("ask");
  live.set({ configDegraded: undefined, reviewBudgetMs: undefined });
  const second = harness.input();
  await harness.evaluate(second);
  expect(second.effect).toBe("allow");
  expect(statuses[0]).toBe(5000);
  expect(statuses[1]).toBe(120_000 * 2 + 60_000);
});

test("a debug switched on between reviews logs a failed status publication", async () => {
  const errors = quietErrors();
  const live = editable({ debug: false });
  const harness = await start({
    ...live.options,
    emit: async (): Promise<void> => {
      throw new Error("emit failed");
    },
  });
  await harness.evaluate(harness.input());
  expect(
    errors.mock.calls.some((call) => String(call[0]).includes("UI event")),
  ).toBe(false);
  live.set({ debug: true });
  await harness.evaluate(harness.input());
  expect(
    errors.mock.calls.some((call) => String(call[0]).includes("UI event")),
  ).toBe(true);
});

test("a config reached by a live edit hashes equal to the same config loaded at startup", () => {
  const startup = resolveConfig({ enforcementMode: "observe" });
  const edited = reviewConfig({
    config: startup,
    brakeSettings: { current: () => DEFAULT_EMERGENCY_BRAKE },
    canAskBrake: false,
    liveSettings: {
      current: () => ({
        ...liveSettingsOf(startup),
        enforcementMode: "enforce",
        reviewBudgetMs: 90_000,
        debug: true,
      }),
    },
  });
  const loaded = resolveConfig({
    enforcementMode: "enforce",
    reviewBudgetMs: 90_000,
    debug: true,
  });
  expect(JSON.stringify(edited)).not.toBe(JSON.stringify(loaded));
  expect(reviewConfigHash(edited)).toBe(reviewConfigHash(loaded));
});

test("an unset reviewBudgetMs deletes the key and never serializes undefined", () => {
  const startup = resolveConfig({ reviewBudgetMs: 90_000 });
  const merged = applyLive(startup, {
    ...liveSettingsOf(startup),
    reviewBudgetMs: undefined,
  });
  expect("reviewBudgetMs" in merged).toBe(false);
  expect(reviewConfigHash(merged)).toBe(reviewConfigHash(resolveConfig({})));
});

const SYSTEM_ONE_BASE: Record<string, unknown> = {
  model: "opencode/jev-1.13-free",
  escalationReviewer: { model: "openai/gpt-6-luna" },
  reviewBudgetMs: 100_000,
  timeoutMs: 30_000,
};

const EDITS: readonly [key: string, value: unknown][] = [
  ["confidenceThreshold", 0.9],
  ["systemOneConfidenceThreshold", 0.8],
  ["systemOneReasoningThreshold", 0.7],
  ["systemOneSupportingConfidenceThreshold", 0.6],
  ["systemOneScopeAlignmentThreshold", 0.65],
  ["systemOneIncompleteEvidenceConfidenceThreshold", 0.95],
  ["systemOneEscalation", "reasoning-first"],
  ["reasoningReviewerAllowStrictness", "permissive"],
  ["systemOneDenialReview", true],
  ["timeoutMs", 90_000],
  ["escalationMode", "deny"],
  ["sessionSteeringStrictness", "permissive"],
  ["otherPluginAskStrictness", "permissive"],
];

for (const [key, value] of EDITS) {
  test(`a live edit of ${key} hashes equal to a fresh load of the same file`, () => {
    const startup = resolveConfig(SYSTEM_ONE_BASE);
    const edited = reviewConfig({
      config: startup,
      brakeSettings: { current: () => DEFAULT_EMERGENCY_BRAKE },
      canAskBrake: false,
      liveSettings: {
        current: () => ({ ...liveSettingsOf(startup), [key]: value }),
      },
    });
    const loaded = resolveConfig({ ...SYSTEM_ONE_BASE, [key]: value });
    expect(reviewConfigHash(edited)).toBe(reviewConfigHash(loaded));
  });
}

test("a live timeoutMs that adds a budget-floor warning leaves the hash equal and the status warnings at the startup list", () => {
  const startup = resolveConfig(SYSTEM_ONE_BASE);
  const loaded = resolveConfig({ ...SYSTEM_ONE_BASE, timeoutMs: 90_000 });
  expect(startup.configWarnings).toBeUndefined();
  expect(loaded.configWarnings?.join(" ")).toContain("reviewBudgetMs");
  const edited = reviewConfig({
    config: startup,
    brakeSettings: { current: () => DEFAULT_EMERGENCY_BRAKE },
    canAskBrake: false,
    liveSettings: {
      current: () => ({ ...liveSettingsOf(startup), timeoutMs: 90_000 }),
    },
  });
  expect(edited.configWarnings).toBeUndefined();
  expect(reviewConfigHash(edited)).toBe(reviewConfigHash(loaded));
});

test("a live timeoutMs changes the derived budget for the next review", () => {
  const startup = resolveConfig({ timeoutMs: 30_000 });
  const edited = reviewConfig({
    config: startup,
    brakeSettings: { current: () => DEFAULT_EMERGENCY_BRAKE },
    canAskBrake: false,
    liveSettings: {
      current: () => ({ ...liveSettingsOf(startup), timeoutMs: 90_000 }),
    },
  });
  expect(reviewBudgetMs(edited)).not.toBe(reviewBudgetMs(startup));
  expect(reviewBudgetMs(edited)).toBe(
    reviewBudgetMs(resolveConfig({ timeoutMs: 90_000 })),
  );
});

function reloadedRule(effect: string): object {
  return { id: "r", source: "global", effect, reason: "why" };
}

test.each([
  { effect: "deny", before: [], running: "review", restarted: "deny" },
  {
    effect: "allow",
    before: [reloadedRule("allow")],
    running: "allow",
    restarted: "review",
  },
])(
  "a $effect rule edited to have an unrecognised key is reported on reload, and the rules change on restart",
  (step) => {
    const directory = tempDir("v2-rule-reload-");
    const path = join(directory, "global.jsonc");
    const { warnings, restore } = captureWarnings();
    setGlobalConfigPathForTests(path);
    const write = (policyRules: readonly object[]): void =>
      writeFileSync(
        path,
        JSON.stringify({ enforcementMode: "enforce", policyRules }),
      );
    /** One server run: its startup config with the live settings applied. */
    const run = (): (() => ReviewerConfig) => {
      const load = (): ReviewerConfig => loadResolvedConfig({}, directory);
      const startup = load();
      const source = createLiveSettingsSource(
        load,
        [{ label: "global", path }],
        () => startup,
      );
      const server = {
        config: startup,
        brakeSettings: { current: () => DEFAULT_EMERGENCY_BRAKE },
        canAskBrake: false,
        liveSettings: source,
      };
      return () => reviewConfig(server);
    };
    const route = (config: ReviewerConfig): string =>
      evaluatePolicy(undefined, undefined, config, config.policyRules)
        .finalRoute;
    try {
      write(step.before);
      const running = run();
      expect(route(running())).toBe(step.running);
      expect(running().configDegraded).toBeUndefined();
      write([{ ...reloadedRule(step.effect), description: "text" }]);
      const edited = running();
      const entry =
        "1 policy rule(s) from the global config have a key other than id, source, when, effect and reason";
      expect(edited.configDegraded).toEqual([entry]);
      expect(warnings).toEqual([
        "permission-reviewer: 1 policy rule(s) in the global config have a key other than id, source, when, effect and reason; automatic approval stays disabled until they are fixed; restart OpenCode if approval stays off after the fix",
      ]);
      expect(route(edited)).toBe(step.running);
      const restarted = run()();
      expect(route(restarted)).toBe(step.restarted);
      expect(restarted.configDegraded).toEqual([entry]);
    } finally {
      restore();
      setGlobalConfigPathForTests(undefined);
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
