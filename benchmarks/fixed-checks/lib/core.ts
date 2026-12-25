import type {
  BrakeRule,
  BrakeRuleValue,
} from "../../../src/kernel/emergency-brake-settings.ts";
import { type Answer, answer, type RawConfig } from "./answer.ts";
import { BenchmarkError } from "./errors.ts";
import type { PluginVersion } from "./open-version.ts";
import type { CommandInput } from "./versions.ts";

export type SettingsName = "defaults" | "brake-asks";
export type Outcome =
  "refused" | "asked" | "asked-after-yes" | "left-to-reviewer";
export type CheckName =
  | "brake-system"
  | "brake-disk"
  | "brake-credentials"
  | "brake-limit"
  | "config-check"
  | "analysis-limit"
  | "incomplete-command";
export interface CheckedCommand {
  outcome: Outcome;
  checks: CheckName[];
}

type RuleMap = Record<string, BrakeRuleValue>;
type CheckInput = Omit<CommandInput, "id">;
const BRAKE_LIMIT_PREFIX =
  "deny|emergency-brake|Emergency brake: command exceeded the static analysis budget";

const BRAKE_CHECKS: readonly (readonly [BrakeRule, CheckName])[] = [
  ["systemDestruction", "brake-system"],
  ["deviceDestruction", "brake-disk"],
  ["credentialExport", "brake-credentials"],
];

const rulesFor = (value: BrakeRuleValue, on?: BrakeRule): RuleMap =>
  Object.fromEntries(
    BRAKE_CHECKS.map(([rule]): [BrakeRule, BrakeRuleValue] => [
      rule,
      on === undefined || on === rule ? value : false,
    ]),
  );

const CONFIG_RAW: RawConfig = { emergencyBrake: { rules: rulesFor(false) } };

const BASE_RAW: RawConfig = { ...CONFIG_RAW, protectedConfigEscalation: false };

const checkedVersions = new WeakSet<PluginVersion>();

function assertBaseRules(version: PluginVersion): void {
  if (checkedVersions.has(version)) return;
  const base = version.config.resolveConfig(BASE_RAW);
  for (const [rule, value] of Object.entries(base.emergencyBrake.rules)) {
    if (value !== false) {
      throw new BenchmarkError(`a brake rule without a name: ${rule}`);
    }
  }
  checkedVersions.add(version);
}

async function switchedChecks(
  version: PluginVersion,
  settings: SettingsName,
  input: CheckInput,
  base: Answer,
): Promise<CheckName[]> {
  const value: BrakeRuleValue = settings === "defaults" ? true : "ask";
  const names: CheckName[] = [
    ...BRAKE_CHECKS.map(([, name]) => name),
    "config-check",
  ];
  const raws: RawConfig[] = [
    ...BRAKE_CHECKS.map(([rule]) => ({
      emergencyBrake: { rules: rulesFor(value, rule) },
      protectedConfigEscalation: false,
    })),
    CONFIG_RAW,
  ];
  const answers = await Promise.all(
    raws.map((raw) => answer(version, input.command, raw, input.workdir)),
  );
  return names.filter((_, index) => answers[index]?.id !== base.id);
}

export async function checkCommand(
  version: PluginVersion,
  settings: SettingsName,
  input: CheckInput,
): Promise<CheckedCommand> {
  assertBaseRules(version);
  const full = await answer(
    version,
    input.command,
    settings === "brake-asks"
      ? { emergencyBrake: { rules: rulesFor("ask") } }
      : undefined,
    input.workdir,
  );
  const outcome = full.outcome;
  if (outcome === "left-to-reviewer") return { outcome, checks: [] };
  if (outcome === "asked-after-yes") {
    if (!full.incomplete) throw new BenchmarkError("a stop without a name");
    return { outcome, checks: ["incomplete-command"] };
  }
  const base = await answer(version, input.command, BASE_RAW, input.workdir);
  if (base.outcome === "refused") {
    if (!base.id.startsWith(BRAKE_LIMIT_PREFIX)) {
      throw new BenchmarkError("a stop without a name");
    }
    return { outcome, checks: ["brake-limit"] };
  }
  if (base.outcome === "asked" && !base.truncated) {
    throw new BenchmarkError("a stop without a name");
  }
  const names = await switchedChecks(version, settings, input, base);
  if (base.outcome === "asked") names.unshift("analysis-limit");
  if (names.length === 0) throw new BenchmarkError("a stop without a name");
  return { outcome, checks: names };
}
