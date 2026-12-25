import type {
  BrakeRule,
  BrakeRuleValue,
  EmergencyBrakeSettings,
} from "../kernel/emergency-brake-settings.ts";
import type { BrakeSettingsEdit } from "../modules/config/services/brake-settings-file.ts";
import {
  ASK_WARNINGS,
  ENABLED,
  type MenuUi,
  OFF_WARNINGS,
  onOff,
  RULE_LABELS,
  ruleText,
} from "./permissions-menu-rows.ts";

type RuleChoice = ReturnType<typeof ruleText>;
type EnabledChoice = ReturnType<typeof onOff>;
type SaveEdit = (edit: BrakeSettingsEdit, done: string) => Promise<void>;

interface SwitchDeps extends Pick<MenuUi, "dialog"> {
  brakeAsk(): Promise<boolean | undefined>;
}

interface Choice<T> {
  title: string;
  value: T;
  description?: string;
}

function ruleOptions(canAsk: boolean): Choice<RuleChoice>[] {
  return [
    { title: "on", value: "on", description: "refuse, nobody can approve" },
    ...(canAsk
      ? [
          {
            title: "ask",
            value: "ask" as const,
            description: "you decide each time",
          },
        ]
      : []),
    { title: "off", value: "off", description: "the reviewer decides" },
  ];
}

function ruleConfirmation(
  rule: BrakeRule,
  label: string,
  current: RuleChoice,
  chosen: RuleChoice,
): { title: string; message: string } | undefined {
  if (chosen === "off")
    return {
      title: `Turn ${label.toLowerCase()} off?`,
      message: OFF_WARNINGS[rule],
    };
  if (chosen !== "ask" || current !== "on") return undefined;
  return {
    title: `Turn ${label.toLowerCase()} to ask?`,
    message: ASK_WARNINGS[rule],
  };
}

function ruleDone(label: string, chosen: RuleChoice): string {
  return chosen === "ask" ? `${label} check: ask` : `${label} check ${chosen}`;
}

async function editEnabled(
  deps: SwitchDeps,
  settings: EmergencyBrakeSettings,
  save: SaveEdit,
): Promise<void> {
  const current = onOff(settings.enabled);
  const chosen = await deps.dialog.select<EnabledChoice>({
    title: "Emergency brake",
    current,
    options: [
      { title: "on", value: "on" },
      { title: "off", value: "off" },
    ],
  });
  if (chosen === undefined || chosen === current) return;
  if (chosen === "off") {
    const confirmed = await deps.dialog.confirm({
      title: "Turn emergency brake off?",
      message: OFF_WARNINGS[ENABLED],
    });
    if (confirmed !== true) return;
  }
  await save(
    { kind: "enabled", value: chosen === "on" },
    `Emergency brake ${chosen}`,
  );
}

async function editRule(
  deps: SwitchDeps,
  rule: BrakeRule,
  settings: EmergencyBrakeSettings,
  save: SaveEdit,
): Promise<void> {
  const label = RULE_LABELS[rule];
  const current = ruleText(settings.rules[rule]);
  const canAsk = (await deps.brakeAsk().catch(() => false)) === true;
  const chosen = await deps.dialog.select<RuleChoice>({
    title: label,
    current,
    options: ruleOptions(canAsk),
  });
  if (chosen === undefined || chosen === current) return;
  const confirmation = ruleConfirmation(rule, label, current, chosen);
  if (confirmation !== undefined) {
    const confirmed = await deps.dialog.confirm(confirmation);
    if (confirmed !== true) return;
  }
  const value: BrakeRuleValue = chosen === "ask" ? "ask" : chosen === "on";
  await save({ kind: "rule", rule, value }, ruleDone(label, chosen));
}

export async function editSwitch(
  deps: SwitchDeps,
  row: BrakeRule | typeof ENABLED,
  settings: EmergencyBrakeSettings,
  save: SaveEdit,
): Promise<void> {
  if (row === ENABLED) await editEnabled(deps, settings, save);
  else await editRule(deps, row, settings, save);
}
