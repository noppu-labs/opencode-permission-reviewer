import { afterEach, beforeEach, expect, test } from "bun:test";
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
  LIVE_KEYS,
  type LiveSettings,
  liveSettingsOf,
} from "../src/modules/config/models/live-keys.ts";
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

function load(): ReviewerConfig {
  loads++;
  return loadResolvedConfig({}, directory, "unknown", {
    printConfigWarnings: false,
  });
}

function source(): LiveSettingsSource {
  return createLiveSettingsSource(
    load,
    [globalConfigPath(), projectConfigPath(directory)],
    loadResolvedConfig({}, directory, "unknown", {
      printConfigWarnings: false,
    }),
  );
}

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

test("LIVE_KEYS lists only the keys the server layer reads itself", () => {
  expect([...LIVE_KEYS]).toEqual([
    "enforcementMode",
    "escalationMode",
    "reviewBudgetMs",
    "debug",
    "configDegraded",
  ]);
});

test("the first current() is the startup values and an unchanged file does not reload", () => {
  write(globalPath, '{ "enforcementMode": "enforce" }');
  const live = source();
  expect(live.current().enforcementMode).toBe("enforce");
  expect(live.current().enforcementMode).toBe("enforce");
  expect(loads).toBe(0);
});

test("a changed global setting is seen on the next current() and reloads once", () => {
  write(globalPath, '{ "enforcementMode": "observe", "debug": false }');
  const live = source();
  write(globalPath, '{ "enforcementMode": "enforce", "debug": true }');
  expect(live.current()).toMatchObject({
    enforcementMode: "enforce",
    debug: true,
  });
  expect(live.current().enforcementMode).toBe("enforce");
  expect(loads).toBe(1);
});

test("a project escalationMode deny survives a global change to manual", () => {
  write(globalPath, '{ "escalationMode": "deny" }');
  write(projectPath, '{ "escalationMode": "deny" }');
  const live = source();
  expect(live.current().escalationMode).toBe("deny");
  write(globalPath, '{ "escalationMode": "manual" }');
  expect(live.current().escalationMode).toBe("deny");
  expect(loads).toBe(1);
});

test("a project change is seen as well", () => {
  write(globalPath, '{ "escalationMode": "manual" }');
  const live = source();
  write(projectPath, '{ "escalationMode": "deny" }');
  expect(live.current().escalationMode).toBe("deny");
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
  expect(Object.keys(live.current()).sort()).toEqual([...LIVE_KEYS].sort());
});

test("a malformed global file keeps enforce and deny, sets configDegraded, and the next valid write clears it", () => {
  write(
    globalPath,
    '{ "enforcementMode": "enforce", "escalationMode": "deny", "reviewBudgetMs": 300000 }',
  );
  const live = source();
  expect(live.current().configDegraded).toBeUndefined();
  write(globalPath, '{ "enforcementMode": "enforce", ');
  const broken = live.current();
  expect(broken.enforcementMode).toBe("enforce");
  expect(broken.escalationMode).toBe("deny");
  expect(broken.reviewBudgetMs).toBe(300000);
  expect(broken.configDegraded).toEqual([
    "global config file is malformed and was ignored",
  ]);
  write(
    globalPath,
    '{ "enforcementMode": "observe", "escalationMode": "manual" }',
  );
  const fixed = live.current();
  expect(fixed.enforcementMode).toBe("observe");
  expect(fixed.escalationMode).toBe("manual");
  expect(fixed.configDegraded).toBeUndefined();
  expect("configDegraded" in fixed).toBe(true);
});

test("an unreadable global file is fail-static as well", () => {
  write(
    globalPath,
    '{ "enforcementMode": "enforce", "escalationMode": "deny" }',
  );
  const live = source();
  rmSync(globalPath);
  mkdirSync(globalPath);
  const broken = live.current();
  expect(broken.enforcementMode).toBe("enforce");
  expect(broken.escalationMode).toBe("deny");
  expect(broken.configDegraded).toEqual([
    "global config file exists but could not be read",
  ]);
});

test("two malformed edits in a row keep the last good values", () => {
  write(globalPath, '{ "escalationMode": "deny" }');
  const live = source();
  write(globalPath, "{ nope");
  live.current();
  write(globalPath, "{ still nope");
  expect(live.current().escalationMode).toBe("deny");
});

test("a deleted global file returns to the defaults without degrading", () => {
  write(globalPath, '{ "escalationMode": "deny" }');
  const live = source();
  rmSync(globalPath);
  expect(live.current()).toMatchObject({ escalationMode: "manual" });
  expect(live.current().configDegraded).toBeUndefined();
});

test("a loader that throws keeps the last good values and degrades", () => {
  write(globalPath, '{ "escalationMode": "deny" }');
  const startup = loadResolvedConfig({}, directory, "unknown", {
    printConfigWarnings: false,
  });
  const live = createLiveSettingsSource(
    () => {
      throw new Error("boom");
    },
    [globalPath],
    startup,
  );
  write(globalPath, '{ "escalationMode": "manual" }');
  const next = live.current();
  expect(next.escalationMode).toBe("deny");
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
