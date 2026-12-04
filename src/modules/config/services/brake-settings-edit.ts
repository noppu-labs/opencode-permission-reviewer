import {
  type EmergencyBrakeSettings,
  normalizeHostPattern,
} from "../../../kernel/emergency-brake-settings.ts";
import { isRecord } from "../../../utils/is-record.ts";
import type { BrakeSettingsEdit } from "./brake-settings-file.ts";

export type Change = (
  text: string,
  path: (string | number)[],
  value: unknown,
) => string;

/** The first field of the stored key with a type the editor cannot work
 *  inside, named in the message. */
export function shapeProblem(brake: unknown): string | undefined {
  if (brake === undefined) return undefined;
  if (!isRecord(brake)) return "emergencyBrake is not an object";
  if (brake.rules !== undefined && !isRecord(brake.rules)) {
    return "emergencyBrake.rules is not an object";
  }
  if (brake.trustedHosts !== undefined && !Array.isArray(brake.trustedHosts)) {
    return "emergencyBrake.trustedHosts is not an array";
  }
  return undefined;
}

export function isNoop(
  edit: BrakeSettingsEdit,
  current: EmergencyBrakeSettings,
): boolean {
  switch (edit.kind) {
    case "enabled":
      return current.enabled === edit.value;
    case "rule":
      return current.rules[edit.rule] === edit.value;
    case "addHost":
      return current.trustedHosts.includes(edit.host);
    case "removeHost":
      return !current.trustedHosts.includes(edit.host);
  }
}

/** The whole list is replaced rather than deleting entries one by one:
 *  jsonc-parser mangles the text when the last item of an array whose closing
 *  bracket shares its line is deleted. */
function withoutHost(
  change: Change,
  text: string,
  hosts: readonly unknown[],
  host: string,
): string {
  const kept = hosts.filter(
    (entry) =>
      typeof entry !== "string" || normalizeHostPattern(entry) !== host,
  );
  return change(text, ["emergencyBrake", "trustedHosts"], kept);
}

export function editedText(
  change: Change,
  text: string,
  edit: BrakeSettingsEdit,
  hosts: readonly unknown[] | undefined,
): string {
  switch (edit.kind) {
    case "enabled":
      return change(text, ["emergencyBrake", "enabled"], edit.value);
    case "rule":
      return change(text, ["emergencyBrake", "rules", edit.rule], edit.value);
    case "addHost":
      return hosts === undefined
        ? change(text, ["emergencyBrake", "trustedHosts"], [edit.host])
        : change(text, ["emergencyBrake", "trustedHosts", -1], edit.host);
    case "removeHost":
      return withoutHost(change, text, hosts ?? [], edit.host);
  }
}

/** The edit with its host in normal form, or the refusal message when the
 *  host is not a pattern. */
export function normalizedEdit(
  edit: BrakeSettingsEdit,
): BrakeSettingsEdit | string {
  if (edit.kind !== "addHost" && edit.kind !== "removeHost") return edit;
  const host = normalizeHostPattern(edit.host);
  return host === undefined
    ? `"${edit.host.trim()}" is not a host pattern`
    : { kind: edit.kind, host };
}
