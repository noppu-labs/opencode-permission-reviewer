import type { Plugin } from "@opencode/plugin/tui";
import {
  BRAKE_RULES,
  type BrakeRule,
  type EmergencyBrakeSettings,
} from "../kernel/emergency-brake-settings.ts";
import type { SectionId } from "./permissions-menu-section-list.ts";

type Context = Parameters<Plugin.Definition["setup"]>[0];

/** What the menu needs of the host: its dialogs and toasts. */
export interface MenuUi {
  dialog: Pick<Context["ui"]["dialog"], "select" | "confirm" | "prompt">;
  toast(options: {
    variant: "success" | "warning" | "error";
    message: string;
  }): void;
}

export const ENABLED = "enabled";
export const HOSTS = "hosts";

export const SECTION_PREFIX = "section:";

type SectionRow = `${typeof SECTION_PREFIX}${SectionId}`;

export type Row = BrakeRule | typeof ENABLED | typeof HOSTS | SectionRow;

export function isSectionRow(row: Row): row is SectionRow {
  return row.startsWith(SECTION_PREFIX);
}

export const RULE_LABELS: Readonly<Record<BrakeRule, string>> = {
  systemDestruction: "System destruction",
  deviceDestruction: "Device destruction",
  credentialExport: "Credential export",
};

/** One sentence per switch on what stops being caught when it goes off. */
export const OFF_WARNINGS: Readonly<
  Record<BrakeRule | typeof ENABLED, string>
> = {
  enabled:
    "Turning the emergency brake off stops every brake check from blocking commands before review.",
  systemDestruction:
    "Commands that wipe the root filesystem, such as rm -rf /, will no longer be caught before review.",
  deviceDestruction:
    "Commands that write over a block device, such as > /dev/sda, will no longer be caught before review.",
  credentialExport:
    "Commands that send credentials or secrets to a network host will no longer be caught before review.",
};

export const onOff = (value: boolean): "on" | "off" => (value ? "on" : "off");

function hostsSummary(hosts: readonly string[]): string {
  const [first] = hosts;
  return first === undefined ? "none" : `${hosts.length} · ${first}`;
}

/** The main menu: the master switch, one row per rule, then the trusted hosts, then one entry per settings section, each under its heading. */
export function rowOptions(
  settings: EmergencyBrakeSettings,
  sections: readonly { id: SectionId; title: string }[],
): Array<{ title: string; value: Row; category: string }> {
  const suffix = settings.enabled ? "" : " · brake off";
  return [
    {
      title: `Enabled  ${onOff(settings.enabled)}`,
      value: ENABLED,
      category: "Emergency brake",
    },
    ...BRAKE_RULES.map((rule) => ({
      title: `${RULE_LABELS[rule]}  ${onOff(settings.rules[rule])}${suffix}`,
      value: rule,
      category: "Brake rules",
    })),
    {
      title: `Trusted hosts  ${hostsSummary(settings.trustedHosts)}`,
      value: HOSTS,
      category: "Credential export exceptions",
    },
    ...sections.map((section) => ({
      title: `${section.title} ›`,
      value: `${SECTION_PREFIX}${section.id}` as const,
      category: "Settings",
    })),
  ];
}
