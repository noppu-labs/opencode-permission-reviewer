import { statSync } from "node:fs";
import {
  DEFAULT_EMERGENCY_BRAKE,
  type EmergencyBrakeSettings,
} from "../../../kernel/emergency-brake-settings.ts";
import { resolveEmergencyBrake } from "../models/config-emergency-brake.ts";
import { type ConfigLayer, readConfigLayer } from "./layer-read.ts";

export interface BrakeSettingsSource {
  current(): EmergencyBrakeSettings;
}

/** The file's identity as one string; an atomic replacement changes the inode
 *  and ctime even when the size and mtime stay the same. Absent or
 *  unreadable is its own key. */
export function fileKey(path: string): string {
  try {
    const info = statSync(path);
    return [
      "present",
      info.dev,
      info.ino,
      info.size,
      info.mtimeMs,
      info.ctimeMs,
    ].join(":");
  } catch {
    return "absent";
  }
}

/** The brake settings of the global config at `path`, re-read only when the
 *  file's key changes. A file that is missing, unreadable or malformed gives
 *  the defaults (brake on). The first `current()` always reads. */
export function createBrakeSettingsSource(
  path: string,
  read: (path: string) => ConfigLayer = readConfigLayer,
): BrakeSettingsSource {
  let key: string | undefined;
  let settings = DEFAULT_EMERGENCY_BRAKE;
  return {
    current(): EmergencyBrakeSettings {
      const next = fileKey(path);
      if (next === key) return settings;
      key = next;
      const layer = read(path);
      settings =
        layer.status === "ok"
          ? resolveEmergencyBrake(layer.raw.emergencyBrake).settings
          : DEFAULT_EMERGENCY_BRAKE;
      return settings;
    },
  };
}
