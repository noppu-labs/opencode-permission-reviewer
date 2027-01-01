import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIVE_KEYS } from "../src/modules/config/models/live-keys.ts";
import {
  PANEL_KEYS,
  type PanelKey,
  reloadOf,
} from "../src/modules/config/models/panel-keys.ts";
import { setGlobalConfigPathForTests } from "../src/modules/config/services/loader.ts";
import { hostPermissionsDeps } from "../src/ui/permissions-menu-deps.ts";

let directory: string;
let path: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "permissions-deps-"));
  path = join(directory, "permission-reviewer.jsonc");
  setGlobalConfigPathForTests(path);
});

afterEach(() => {
  setGlobalConfigPathForTests(undefined);
  rmSync(directory, { recursive: true, force: true });
});

function deps(): ReturnType<typeof hostPermissionsDeps> {
  return hostPermissionsDeps({
    dialog: {} as never,
    toast: { show: () => {} } as never,
    serverSettings: async () => undefined,
    brakeAsk: async () => true,
    panelSettings: async () => undefined,
  });
}

test("the panel is read from and written to the global config file", async () => {
  writeFileSync(path, '{ "enforcementMode": "enforce" }\n');
  const host = deps();
  const read = host.readPanel();
  expect(read.status).toBe("ok");
  if (read.status !== "ok") return;
  expect(read.settings.enforcementMode).toBe("enforce");
  const written = await host.writePanel(
    { kind: "set", key: "escalationMode", value: "deny" },
    read.settings,
  );
  expect(written.ok).toBe(true);
  expect(readFileSync(path, "utf8")).toContain('"escalationMode": "deny"');
});

test("a write based on settings the file no longer holds is refused", async () => {
  writeFileSync(path, '{ "enforcementMode": "enforce" }\n');
  const host = deps();
  const read = host.readPanel();
  if (read.status !== "ok") throw new Error("read failed");
  writeFileSync(path, '{ "enforcementMode": "observe" }\n');
  const written = await host.writePanel(
    { kind: "set", key: "enforcementMode", value: "observe" },
    read.settings,
  );
  expect(written.ok).toBe(false);
});

test("the sixteen settings the server reloads at the next review are live, the rest restart", () => {
  const host = deps();
  const live = Object.keys(PANEL_KEYS).filter(
    (key) => host.reloadOf(key as PanelKey) === "live",
  );
  expect(live.sort()).toEqual(
    [
      "enforcementMode",
      "escalationMode",
      "sessionSteeringStrictness",
      "otherPluginAskStrictness",
      "systemOneEscalation",
      "reasoningReviewerAllowStrictness",
      "systemOneDenialReview",
      "confidenceThreshold",
      "systemOneConfidenceThreshold",
      "systemOneReasoningThreshold",
      "systemOneSupportingConfidenceThreshold",
      "systemOneScopeAlignmentThreshold",
      "systemOneIncompleteEvidenceConfidenceThreshold",
      "timeoutMs",
      "reviewBudgetMs",
      "debug",
    ].sort(),
  );
  for (const key of [
    "model",
    "variant",
    "escalationReviewerModel",
    "audit",
    "auditPath",
    "askDecisions",
    "retainReviewSessions",
  ] as const)
    expect(host.reloadOf(key)).toBe("restart");
});

test("every file live key has a panel row", () => {
  const rows = Object.keys(PANEL_KEYS).filter(
    (key) => reloadOf(key as PanelKey) === "live",
  );
  const paths = rows.map(
    (key) => PANEL_KEYS[key as PanelKey].path[0] as string,
  );
  const keys = LIVE_KEYS.filter((key) => key !== "configDegraded");
  expect(paths.sort()).toEqual([...keys].sort());
});

test("the brake settings are read from and written to the same file", async () => {
  writeFileSync(path, '{ "emergencyBrake": { "enabled": false } }\n');
  const host = deps();
  const read = host.read();
  expect(read.status).toBe("ok");
  if (read.status === "ok") expect(read.settings.enabled).toBe(false);
  const written = await host.write({ kind: "enabled", value: true });
  expect(written.ok).toBe(true);
  expect(readFileSync(path, "utf8")).toContain("true");
});

test("wait resolves after the delay", async () => {
  const before = Date.now();
  await deps().wait(5);
  expect(Date.now() - before).toBeGreaterThanOrEqual(4);
});
