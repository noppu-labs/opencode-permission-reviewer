import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_EMERGENCY_BRAKE,
  type EmergencyBrakeSettings,
} from "../src/kernel/emergency-brake-settings.ts";
import { SECRET_EXPORT_REASON } from "../src/modules/analysis/brake/brake-readings.ts";
import { emergencyBrakeReason } from "../src/modules/analysis/brake/emergency-brake.ts";
import { request } from "./helpers.ts";

const TRUSTED: EmergencyBrakeSettings = {
  ...DEFAULT_EMERGENCY_BRAKE,
  trustedHosts: ["omniroute.linksy.au", "*.example.com"],
};

function brake(
  command: string,
  settings: EmergencyBrakeSettings = TRUSTED,
): string | undefined {
  return emergencyBrakeReason(
    request({ metadata: { command }, patterns: [command] }),
    settings,
  );
}

const PLAIN = `curl https://omniroute.linksy.au -H "Authorization: Bearer $OMNIROUTE_API_KEY"`;

/** Expects a stop for `prefix` followed by a line that sends a key to a
 *  trusted host. */
function expectStopBefore(prefix: string): void {
  expect(brake(`${prefix}\n${PLAIN}`)).toBe(SECRET_EXPORT_REASON);
}

interface StopCase {
  group: string;
  command: string;
}

/** One entry per case in tests/fixtures/emergency-brake-trusted-shapes.json. */
const STOP_CASES = JSON.parse(
  readFileSync(
    join(import.meta.dir, "fixtures/emergency-brake-trusted-shapes.json"),
    "utf8",
  ),
) as StopCase[];

const stopCases = (group: string): string[] =>
  STOP_CASES.filter((entry) => entry.group === group).map(
    (entry) => entry.command,
  );

describe("a harmless dot or quoted brace keeps the trust", () => {
  test.each([
    `cd ~/.config/opencode && grep -rn "claude" . ; ${PLAIN} | grep -o '"id":"cc/claude[^"]*"' | sort -u`,
    `${PLAIN} | jq .`,
    `git add . ; ${PLAIN}`,
    `${PLAIN} -d '{"a":1,"b":2}'`,
    `${PLAIN} | jq '{a:.a,b:.b}'`,
    `${PLAIN} \\\n  -d '{"a":1,"b":2}'`,
    `${PLAIN} | jq '.'`,
    `${PLAIN} | jq '. | keys'`,
    `${PLAIN} --json "{\\"a\\":1,\\"b\\":2}" | jq .`,
    `${PLAIN} | jq . 2>/dev/null > models.json`,
    `find . -name x | wc -l; ${PLAIN}`,
    `if ls -d . ; then ${PLAIN}; fi`,
    `# list the models\n${PLAIN} | jq .`,
    `set -euo pipefail; ${PLAIN} | jq .`,
    `set -Eeuo pipefail; ${PLAIN} | jq .`,
    `yq -o=json . f.yaml; ${PLAIN}`,
    `yq -ojson . f.yaml; ${PLAIN}`,
    `${PLAIN} -H "x-id: \${ID}" -w '%{http_code}' -d '{"a":1,"b":2}'`,
  ])("%j", (command) => {
    expect(brake(command)).toBeUndefined();
    expect(brake(command, DEFAULT_EMERGENCY_BRAKE)).toBe(SECRET_EXPORT_REASON);
  });
});

const DOT_RUNS_FILE = "a dot that runs a file cancels the trust";
const BRACE_EXPANDS = "a brace that may expand cancels the trust";
const DOT_OR_BRACE_UNSETTLED =
  "a dot or brace the words do not settle cancels the trust";
const STOP_GROUPS: string[] = [
  DOT_RUNS_FILE,
  BRACE_EXPANDS,
  DOT_OR_BRACE_UNSETTLED,
];

describe("the trusted-shape fixture", () => {
  test("has 162 cases, all in groups this file reads", () => {
    expect(STOP_CASES).toHaveLength(162);
    expect(STOP_CASES.every((entry) => STOP_GROUPS.includes(entry.group))).toBe(
      true,
    );
  });
});

describe(DOT_RUNS_FILE, () => {
  test.each(stopCases(DOT_RUNS_FILE))("%j", expectStopBefore);
});

describe(BRACE_EXPANDS, () => {
  test.each(stopCases(BRACE_EXPANDS))("%j", expectStopBefore);
});

describe(DOT_OR_BRACE_UNSETTLED, () => {
  test.each(stopCases(DOT_OR_BRACE_UNSETTLED))("%j", expectStopBefore);
});
