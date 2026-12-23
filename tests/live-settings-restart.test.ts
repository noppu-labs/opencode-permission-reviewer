import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import {
  createLiveSettingsSource,
  type LiveSettingsSource,
} from "../src/modules/config/services/live-settings-source.ts";
import { loadResolvedConfig } from "../src/modules/config/services/loader.ts";
import { noModelReason } from "../src/modules/config/services/startup-reasons.ts";
import {
  DEGRADED_FILE,
  files,
  load,
  loadStartup,
  source,
  useLiveSettingsFiles,
  write,
} from "./live-settings-files.ts";

useLiveSettingsFiles();

const INVALID_MODEL = "global config model is invalid and was ignored";
const RESTART =
  "the model was invalid when OpenCode started; restart OpenCode to load the current config";

test("a model invalid at startup keeps the run degraded after the file is fixed, across later reloads", () => {
  write(files.globalPath, '{ "model": "a/" }');
  const live = source();
  expect(live.current().configDegraded).toEqual([INVALID_MODEL]);
  write(files.globalPath, '{ "model": "nope" }');
  expect(live.current().configDegraded).toEqual([INVALID_MODEL]);
  write(files.globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toEqual([RESTART]);
  expect(live.lastPublished?.().configDegraded).toEqual([RESTART]);
  write(files.globalPath, '{ "model": "a/b", "debug": true }');
  expect(live.current()).toMatchObject({
    debug: true,
    configDegraded: [RESTART],
  });
  write(files.globalPath, '{ "model": "a/" }');
  expect(live.current().configDegraded).toEqual([INVALID_MODEL]);
});

test.each([
  ["removed", "{}"],
  ["set to the default", JSON.stringify({ model: DEFAULT_CONFIG.model })],
])("a model invalid at startup and then %s needs no restart", (_name, text) => {
  write(files.globalPath, '{ "model": "a/" }');
  const live = source();
  write(files.globalPath, text);
  expect(live.current().configDegraded).toBeUndefined();
  write(files.globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toEqual([RESTART]);
});

test("a deleted file does not count as a removed model", () => {
  write(files.globalPath, '{ "model": "a/" }');
  const live = source();
  rmSync(files.globalPath);
  expect(live.current().configDegraded).toContain(INVALID_MODEL);
});

test("the restart entry joins the lost-file and other degraded entries", () => {
  write(files.globalPath, '{ "model": "a/" }');
  const live = source();
  write(files.globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toEqual([RESTART]);
  write(files.globalPath, "{ nope");
  const broken = live.current().configDegraded ?? [];
  expect(broken).toHaveLength(3);
  expect(broken).toEqual(expect.arrayContaining([...DEGRADED_FILE, RESTART]));
  rmSync(files.globalPath);
  const gone = live.current().configDegraded ?? [];
  expect(gone).toHaveLength(2);
  expect(gone).toContain(RESTART);
  write(files.globalPath, '{ "model": "a/b", "escalationMode": "DENY" }');
  expect(live.current().configDegraded).toEqual([
    "global config escalationMode is invalid and was ignored",
    RESTART,
  ]);
  write(files.globalPath, '{ "model": "a/b" }');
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
    [{ label: "global", path: files.globalPath }],
    () => startup,
  );
  return { live, failing };
}

test("the restart entry survives a reload that throws", () => {
  write(files.globalPath, '{ "model": "a/" }');
  const { live, failing } = failingSource();
  write(files.globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toEqual([RESTART]);
  failing.now = true;
  write(files.globalPath, '{ "model": "a/b", "debug": true }');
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
      write(files.globalPath, JSON.stringify({ model: startupModel }));
    });

    test.each([
      ["malformed", (): void => write(files.globalPath, "{ nope")],
      ["deleted", (): void => rmSync(files.globalPath)],
      [
        "unreadable",
        (): void => {
          rmSync(files.globalPath);
          mkdirSync(files.globalPath);
        },
      ],
    ])("stays reported once the file is %s", (_name, lose) => {
      const live = source();
      write(files.globalPath, '{ "model": "b/" }');
      expect(live.current().configDegraded).toEqual([INVALID_MODEL]);
      lose();
      expect(invalidModelIn(live)).toBe(1);
      expect(live.current().configDegraded?.length).toBeGreaterThan(1);
      write(files.projectPath, "{}");
      expect(invalidModelIn(live)).toBe(1);
    });

    test("stays reported when the next load throws", () => {
      const { live, failing } = failingSource();
      write(files.globalPath, '{ "model": "b/" }');
      expect(invalidModelIn(live)).toBe(1);
      failing.now = true;
      write(files.globalPath, '{ "model": "a/b" }');
      expect(live.current().configDegraded).toEqual([
        "config could not be reloaded",
        INVALID_MODEL,
      ]);
    });
  });
}

test("a valid model clears the entry after the file was lost", () => {
  write(files.globalPath, '{ "model": "a/b" }');
  const live = source();
  write(files.globalPath, '{ "model": "a/" }');
  live.current();
  write(files.globalPath, "{ nope");
  live.current();
  write(files.globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toBeUndefined();
});

test("while the project file is lost, the model follows the global file", () => {
  write(files.globalPath, '{ "model": "a/b" }');
  write(files.projectPath, "{}");
  const live = source();
  rmSync(files.projectPath);
  expect(invalidModelIn(live)).toBe(0);
  write(files.globalPath, '{ "model": "a/" }');
  expect(invalidModelIn(live)).toBe(1);
  write(files.globalPath, "{ nope");
  expect(invalidModelIn(live)).toBe(1);
  write(files.globalPath, '{ "model": "a/b" }');
  expect(invalidModelIn(live)).toBe(0);
  write(files.globalPath, "{ nope");
  expect(invalidModelIn(live)).toBe(0);
});

test("a lost project file needs no restart when the global file gives the running model", () => {
  write(files.globalPath, '{ "model": "a/" }');
  write(files.projectPath, "{}");
  const live = source();
  rmSync(files.projectPath);
  write(files.globalPath, "{}");
  const entries = live.current().configDegraded ?? [];
  expect(entries).toHaveLength(1);
  expect(entries[0]).toContain("project config file");
  write(files.globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toContain(RESTART);
});

test("a global file that turned up while the project file was lost degrades when it is deleted", () => {
  write(files.projectPath, "{}");
  const live = source();
  rmSync(files.projectPath);
  write(files.globalPath, '{ "model": "a/" }');
  live.current();
  rmSync(files.globalPath);
  expect(live.current().configDegraded?.join(" ")).toContain(
    "global config file",
  );
  expect(invalidModelIn(live)).toBe(1);
});

test("an invalid trusted inline model at startup is kept as well", () => {
  write(files.globalPath, "{}");
  const startup = loadResolvedConfig(
    { model: "a/" },
    files.directory,
    "trusted",
  );
  const live = createLiveSettingsSource(
    load,
    [{ label: "global", path: files.globalPath }],
    () => startup,
  );
  write(files.globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toEqual([RESTART]);
});

test("a model broken and fixed after a valid startup clears", () => {
  write(files.globalPath, '{ "model": "a/b" }');
  const live = source();
  write(files.globalPath, '{ "model": "a/" }');
  expect(live.current().configDegraded).toEqual([INVALID_MODEL]);
  write(files.globalPath, '{ "model": "a/b" }');
  expect(live.current().configDegraded).toBeUndefined();
});

test.each([
  { escalationMode: "DENY" },
  { enforcementMode: "ENFORCE" },
  { policyRules: [{ id: "" }] },
  { escalationReviewer: { model: "a/" } },
  { systemOneProvider: null },
])("%j at startup clears once removed", (raw) => {
  write(files.globalPath, JSON.stringify(raw));
  const live = source();
  expect(live.current().configDegraded).toHaveLength(1);
  write(files.globalPath, "{}");
  expect(live.current().configDegraded).toBeUndefined();
});

const RULE = {
  id: "r",
  source: "global",
  effect: "deny",
  reason: "r",
  when: { always: true },
};
const restartFor = (what: string): string =>
  `${what} was invalid when OpenCode started; restart OpenCode to load the current config`;
const FILE_RESTART =
  "the global config file was unusable when OpenCode started; restart OpenCode to load the current config";
const makeUnreadable = (): void => {
  rmSync(files.globalPath, { force: true });
  mkdirSync(files.globalPath);
};

/** A setting, a value of it that degrades the run, and a valid one. */
const STARTUP_ONLY: [name: string, bad: object, good: object][] = [
  ["policyRules", { policyRules: [{ id: "" }] }, { policyRules: [RULE] }],
  [
    "policyRules",
    { policyRules: [{ ...RULE, effect: "allow", description: "text" }] },
    { policyRules: [{ ...RULE, effect: "allow" }] },
  ],
  [
    "escalationReviewer",
    { escalationReviewer: { model: "a/" } },
    { escalationReviewer: { model: "a/b" } },
  ],
  [
    "escalationReviewer",
    {
      escalationReviewer: { model: "gw/m" },
      systemOneProvider: { providerID: "gw" },
    },
    {
      escalationReviewer: { model: "a/b" },
      systemOneProvider: { providerID: "gw" },
    },
  ],
  [
    "systemOneProvider",
    { systemOneProvider: null },
    { systemOneProvider: { providerID: "gw" } },
  ],
];

describe.each(STARTUP_ONLY)("an invalid %s, %j", (name, bad, good) => {
  test("at startup and then corrected asks for one restart, across later reloads", () => {
    write(files.globalPath, JSON.stringify(bad));
    const live = source();
    const atStartup = live.current().configDegraded ?? [];
    expect(atStartup).toHaveLength(1);
    write(files.globalPath, JSON.stringify(good));
    expect(live.current().configDegraded).toEqual([restartFor(name)]);
    expect(live.lastPublished?.().configDegraded).toEqual([restartFor(name)]);
    write(files.globalPath, JSON.stringify({ ...good, debug: true }));
    expect(live.current()).toMatchObject({
      debug: true,
      configDegraded: [restartFor(name)],
    });
    write(files.globalPath, JSON.stringify(bad));
    expect(live.current().configDegraded).toEqual(atStartup);
  });

  test("at startup and then removed needs none, until another value waits", () => {
    write(files.globalPath, JSON.stringify(bad));
    const live = source();
    write(files.globalPath, JSON.stringify({ model: "a/b" }));
    expect(live.current().configDegraded).toBeUndefined();
    write(files.globalPath, JSON.stringify(good));
    expect(live.current().configDegraded).toEqual([restartFor(name)]);
    write(files.globalPath, "{ nope");
    live.current();
    write(files.globalPath, "{}");
    expect(live.current().configDegraded).toBeUndefined();
  });

  test("that appears while running clears once fixed", () => {
    write(files.globalPath, "{}");
    const live = source();
    write(files.globalPath, JSON.stringify(bad));
    expect(live.current().configDegraded).toHaveLength(1);
    write(files.globalPath, JSON.stringify(good));
    expect(live.current().configDegraded).toBeUndefined();
  });

  test("at startup still counts while the file is lost", () => {
    write(files.globalPath, JSON.stringify(bad));
    const live = source();
    const [reason] = live.current().configDegraded ?? [];
    write(files.globalPath, "{ nope");
    expect(live.current().configDegraded).toContain(reason ?? "");
    rmSync(files.globalPath);
    expect(live.current().configDegraded).toContain(reason ?? "");
    write(files.globalPath, JSON.stringify(good));
    expect(live.current().configDegraded).toEqual([restartFor(name)]);
  });
});

test("only the bad rule removed needs no restart", () => {
  write(files.globalPath, JSON.stringify({ policyRules: [RULE, { id: "" }] }));
  const live = source();
  write(files.globalPath, JSON.stringify({ policyRules: [RULE] }));
  expect(live.current().configDegraded).toBeUndefined();
  write(files.globalPath, JSON.stringify({ policyRules: [RULE, RULE] }));
  expect(live.current().configDegraded).toEqual([restartFor("policyRules")]);
});

const RULE_A: typeof RULE = { ...RULE, id: "a" };
const RULE_B: typeof RULE = { ...RULE, id: "b" };

test.each([
  ["reordered", [RULE_B, RULE_A], [restartFor("policyRules")]],
  [
    "edited",
    [{ ...RULE_A, effect: "manual" }, RULE_B],
    [restartFor("policyRules")],
  ],
  ["unchanged", [RULE_A, RULE_B], undefined],
])("rules kept from a bad startup and then %s", (_name, rules, expected) => {
  write(
    files.globalPath,
    JSON.stringify({ policyRules: [RULE_A, { id: "" }, RULE_B] }),
  );
  const live = source();
  write(files.globalPath, JSON.stringify({ policyRules: rules }));
  expect(live.current().configDegraded).toEqual(expected);
});

const CATCH_ALL: object = { ...RULE, when: undefined };

test.each([
  [
    "a misspelled when, corrected, waits",
    { ...CATCH_ALL, wen: { deletion: true } },
    { ...CATCH_ALL, when: { deletion: true } },
    [restartFor("policyRules")],
  ],
  [
    "a misspelled when, removed with its rule, waits",
    { ...CATCH_ALL, wen: { deletion: true } },
    undefined,
    [restartFor("policyRules")],
  ],
  [
    "a description, removed, leaves the rule that is loaded",
    { ...RULE, description: "text" },
    RULE,
    undefined,
  ],
])(
  "a deny rule that started with an unrecognised key: %s",
  (_name, bad, fixed, expected) => {
    write(files.globalPath, JSON.stringify({ policyRules: [bad] }));
    const live = source();
    expect(live.current().configDegraded).toHaveLength(1);
    write(files.globalPath, JSON.stringify({ policyRules: fixed && [fixed] }));
    expect(live.current().configDegraded).toEqual(expected);
  },
);

test("a removed value waits when it cannot be compared", () => {
  write(files.globalPath, '{ "systemOneProvider": null }');
  const { live, failing } = failingSource();
  write(files.globalPath, '{ "systemOneProvider": { "providerID": "gw" } }');
  live.current();
  failing.now = true;
  write(files.globalPath, "{}");
  expect(live.current().configDegraded).toEqual([
    "config could not be reloaded",
    restartFor("systemOneProvider"),
  ]);
});

test("a project rule added after a bad startup waits for the restart as well", () => {
  write(files.globalPath, "{ nope");
  const live = source();
  write(files.globalPath, "{}");
  expect(live.current().configDegraded).toBeUndefined();
  write(files.projectPath, JSON.stringify({ policyRules: [RULE] }));
  expect(live.current().configDegraded).toEqual([FILE_RESTART]);
});

test("a trusted inline value invalid at startup joins the unusable file in one entry", () => {
  write(files.globalPath, "{ nope");
  const startup = loadResolvedConfig(
    { policyRules: [{}] },
    files.directory,
    "trusted",
  );
  const live = createLiveSettingsSource(
    load,
    [{ label: "global", path: files.globalPath }],
    () => startup,
  );
  write(files.globalPath, JSON.stringify({ policyRules: [RULE] }));
  expect(live.current().configDegraded).toEqual([
    "the global config file was unusable and policyRules was invalid when OpenCode started; restart OpenCode to load the current config",
  ]);
});

test("several settings share one restart entry that names those still waiting", () => {
  const bad = {
    model: "a/",
    policyRules: [{ id: "" }],
    systemOneProvider: null,
  };
  write(files.globalPath, JSON.stringify(bad));
  const live = source();
  write(
    files.globalPath,
    JSON.stringify({ ...bad, model: "a/b", policyRules: [RULE] }),
  );
  expect(live.current().configDegraded).toEqual([
    "global config systemOneProvider is invalid and was ignored: systemOneProvider must be an object",
    "the model and policyRules were invalid when OpenCode started; restart OpenCode to load the current config",
  ]);
  write(
    files.globalPath,
    JSON.stringify({
      policyRules: [RULE],
      systemOneProvider: { providerID: "gw" },
    }),
  );
  expect(live.current().configDegraded).toEqual([
    "policyRules and systemOneProvider were invalid when OpenCode started; restart OpenCode to load the current config",
  ]);
});

describe.each([
  ["malformed", (): void => write(files.globalPath, "{ nope")],
  ["unreadable", makeUnreadable],
])("a global file %s at startup", (_name, breakFile) => {
  const fix = (raw: object): void => {
    rmSync(files.globalPath, { recursive: true, force: true });
    write(files.globalPath, JSON.stringify(raw));
  };

  test.each([
    { model: "a/b" },
    { policyRules: [RULE] },
    { systemOneProvider: { providerID: "gw" } },
    { escalationReviewer: { model: "a/b" } },
    { variant: "high" },
    { riskPolicy: { onReviewerFailure: "deny" } },
    { protectedConfigEscalation: false },
  ])("asks for a restart once the file gives %j", (raw) => {
    breakFile();
    const live = source();
    expect(live.current().configDegraded).toHaveLength(1);
    fix(raw);
    expect(live.current().configDegraded).toEqual([FILE_RESTART]);
    fix({ ...raw, debug: true });
    expect(live.current()).toMatchObject({
      debug: true,
      configDegraded: [FILE_RESTART],
    });
    fix({ ...raw, model: "a/" });
    expect(live.current().configDegraded).toContain(INVALID_MODEL);
  });

  test("needs none when the file asks only for what is loaded", () => {
    breakFile();
    const live = source();
    fix({
      model: DEFAULT_CONFIG.model,
      enforcementMode: "enforce",
      emergencyBrake: { enabled: false },
      systemOneEscalation: "reasoning-first",
    });
    expect(live.current()).toMatchObject({ enforcementMode: "enforce" });
    expect(live.current().configDegraded).toBeUndefined();
  });

  test("a rule that is still invalid does not hide a new model that waits", () => {
    breakFile();
    const live = source();
    fix({ model: "a/b", policyRules: [{ id: "" }] });
    expect(live.current().configDegraded).toEqual([
      "1 policy rule(s) from the global config were dropped by validation",
      FILE_RESTART,
    ]);
  });

  test("a deleted file does not count as a corrected one", () => {
    breakFile();
    const live = source();
    rmSync(files.globalPath, { recursive: true });
    expect(live.current().configDegraded).toEqual([FILE_RESTART]);
    write(files.globalPath, "{}");
    expect(live.current().configDegraded).toBeUndefined();
  });
});

test("an unusable global file is reported when the reload throws as well", () => {
  write(files.globalPath, "{}");
  const { live, failing } = failingSource();
  failing.now = true;
  write(files.globalPath, "{ nope");
  expect(live.current().configDegraded).toEqual([
    "config could not be reloaded",
    ...DEGRADED_FILE,
  ]);
  failing.now = false;
  write(files.globalPath, "{}");
  expect(live.current().configDegraded).toBeUndefined();
});

test("a file that was malformed at startup is not called malformed once it is readable but cannot be loaded", () => {
  write(files.globalPath, "{ nope");
  const { live, failing } = failingSource();
  failing.now = true;
  write(files.globalPath, "{}");
  expect(live.current().configDegraded).toEqual([
    "config could not be reloaded",
    FILE_RESTART,
  ]);
});

const PROJECT_LOST =
  "project config file is missing or unusable since it was last read; the last good live settings stay in force";
const noModelIn = (live: LiveSettingsSource): string | undefined =>
  noModelReason({ configDegraded: live.current().configDegraded ?? [] });
const loseGlobal = (): void => write(files.globalPath, "{ nope");

/** A session whose unusable global file was fixed while the project file asked
 *  for a rule, so that the settings loaded at startup are the ones asked for. */
function settledWithProjectRule(): LiveSettingsSource {
  loseGlobal();
  write(files.projectPath, JSON.stringify({ policyRules: [RULE] }));
  const live = source();
  write(files.globalPath, "{}");
  expect(live.current().configDegraded).toBeUndefined();
  return live;
}

describe.each([
  ["deleted", (): void => rmSync(files.projectPath)],
  ["malformed", (): void => write(files.projectPath, "{ nope")],
])("a project file %s after an unusable startup was settled", (_name, lose) => {
  test("keeps the model reviewing, without approval", () => {
    const live = settledWithProjectRule();
    lose();
    expect(live.current().configDegraded).toEqual([PROJECT_LOST]);
    expect(noModelIn(live)).toBeUndefined();
    write(files.globalPath, " {} ");
    expect(live.current().configDegraded).toEqual([PROJECT_LOST]);
  });

  test("asks for the restart while the global file differs, and names both files", () => {
    const live = settledWithProjectRule();
    lose();
    write(files.globalPath, '{ "variant": "high" }');
    expect(live.current().configDegraded).toEqual([PROJECT_LOST, FILE_RESTART]);
    expect(noModelIn(live)).toBe(`${FILE_RESTART}; ${PROJECT_LOST}.`);
    write(files.globalPath, "{}");
    expect(live.current().configDegraded).toEqual([PROJECT_LOST]);
  });

  test("keeps the model reviewing once a change from before the loss is undone", () => {
    const live = settledWithProjectRule();
    write(files.globalPath, '{ "variant": "high" }');
    expect(live.current().configDegraded).toEqual([FILE_RESTART]);
    lose();
    expect(live.current().configDegraded).toEqual([PROJECT_LOST, FILE_RESTART]);
    write(files.globalPath, "{}");
    expect(live.current().configDegraded).toEqual([PROJECT_LOST]);
  });

  test("asks for the restart after an edit of a startup value, not of a live one", () => {
    const live = settledWithProjectRule();
    lose();
    const liveOnly = { debug: true, emergencyBrake: { enabled: false } };
    write(files.globalPath, JSON.stringify(liveOnly));
    expect(live.current().configDegraded).toEqual([PROJECT_LOST]);
    write(files.globalPath, JSON.stringify({ ...liveOnly, audit: true }));
    expect(live.current().configDegraded).toEqual([PROJECT_LOST, FILE_RESTART]);
  });

  test("asks for the restart once the global file is deleted as well", () => {
    const live = settledWithProjectRule();
    lose();
    live.current();
    rmSync(files.globalPath);
    expect(noModelIn(live)).toContain(FILE_RESTART);
  });

  test("clears once it is back as it was", () => {
    const live = settledWithProjectRule();
    lose();
    live.current();
    write(files.projectPath, JSON.stringify({ policyRules: [RULE] }));
    expect(live.current().configDegraded).toBeUndefined();
  });

  test("still waits once the global file is broken and fixed", () => {
    const live = settledWithProjectRule();
    lose();
    loseGlobal();
    expect(noModelIn(live)).toContain("is malformed");
    write(files.globalPath, "{}");
    expect(live.current().configDegraded).toEqual([PROJECT_LOST]);
  });
});

test("a setting changed and settled apart from the others keeps its own contents", () => {
  write(
    files.globalPath,
    JSON.stringify({ policyRules: [{ id: "" }], systemOneProvider: null }),
  );
  write(files.projectPath, JSON.stringify({ policyRules: [RULE] }));
  const live = source();
  write(files.globalPath, "{}");
  expect(live.current().configDegraded).toBeUndefined();
  const provider = { systemOneProvider: { providerID: "gw" } };
  write(files.globalPath, JSON.stringify(provider));
  expect(live.current().configDegraded).toEqual([
    restartFor("systemOneProvider"),
  ]);
  rmSync(files.projectPath);
  expect(live.current().configDegraded).toEqual([
    PROJECT_LOST,
    restartFor("systemOneProvider"),
  ]);
});

test("a live setting edited in the project file before it was lost changes nothing", () => {
  const live = settledWithProjectRule();
  loseGlobal();
  live.current();
  write(
    files.projectPath,
    JSON.stringify({ policyRules: [RULE], escalationMode: "deny" }),
  );
  live.current();
  rmSync(files.projectPath);
  live.current();
  write(files.globalPath, "{}");
  expect(live.current().configDegraded).toEqual([PROJECT_LOST]);
});

test.each([
  ["cannot be loaded", "{}", true],
  ["is deleted", undefined, false],
])(
  "a settled global file that then %s asks for the restart",
  (_name, text, fails) => {
    loseGlobal();
    const { live, failing } = failingSource();
    write(files.globalPath, "{}");
    expect(live.current().configDegraded).toBeUndefined();
    failing.now = fails;
    if (text === undefined) rmSync(files.globalPath);
    else write(files.globalPath, text);
    expect(live.current().configDegraded).toHaveLength(2);
    expect(live.current().configDegraded).toContain(FILE_RESTART);
  },
);

test("a project file edited before it was lost is the one that counts", () => {
  const live = settledWithProjectRule();
  write(files.projectPath, '{ "variant": "high", "policyRules": [] }');
  expect(live.current().configDegraded).toEqual([FILE_RESTART]);
  rmSync(files.projectPath);
  expect(live.current().configDegraded).toEqual([PROJECT_LOST, FILE_RESTART]);
});

test("a project file edited while the global file was broken is the one that counts", () => {
  const live = settledWithProjectRule();
  loseGlobal();
  live.current();
  write(files.projectPath, JSON.stringify({ policyRules: [RULE, RULE] }));
  live.current();
  rmSync(files.projectPath);
  live.current();
  write(files.globalPath, "{}");
  expect(live.current().configDegraded).toEqual([PROJECT_LOST, FILE_RESTART]);
});

test("a project rule added after the start and then deleted needs no restart", () => {
  loseGlobal();
  const live = source();
  write(files.globalPath, "{}");
  live.current();
  write(files.projectPath, JSON.stringify({ policyRules: [RULE] }));
  expect(live.current().configDegraded).toEqual([FILE_RESTART]);
  rmSync(files.projectPath);
  expect(live.current().configDegraded).toEqual([PROJECT_LOST]);
});

test("a setting settled with the project file stays settled without it", () => {
  write(files.globalPath, JSON.stringify({ policyRules: [{ id: "" }] }));
  write(files.projectPath, JSON.stringify({ policyRules: [RULE] }));
  const live = source();
  write(files.globalPath, "{}");
  expect(live.current().configDegraded).toBeUndefined();
  rmSync(files.projectPath);
  expect(live.current().configDegraded).toEqual([PROJECT_LOST]);
  write(files.globalPath, JSON.stringify({ policyRules: [RULE] }));
  expect(live.current().configDegraded).toEqual([
    PROJECT_LOST,
    restartFor("policyRules"),
  ]);
});
