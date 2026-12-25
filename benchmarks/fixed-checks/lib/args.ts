import type { SettingsName } from "./core.ts";

export type SettingChoice = SettingsName | "both";

export interface CheckOptions {
  command: "check";
  lists: string[];
  version: string;
  settings: SettingChoice;
  show: boolean;
  summary: string | undefined;
}

export type CompareOptions = Omit<CheckOptions, "command" | "version"> & {
  command: "compare";
  from: string;
  to: string;
};

export function settingsFor(choice: SettingChoice): SettingsName[] {
  return choice === "both" ? ["defaults", "brake-asks"] : [choice];
}
