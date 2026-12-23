import {
  BRAKE_RULES,
  DEFAULT_EMERGENCY_BRAKE,
  type EmergencyBrakeSettings,
  normalizeHostPattern,
} from "../../../kernel/emergency-brake-settings.ts";
import { isRecord } from "../../../utils/is-record.ts";

function resolveRules(raw: unknown): EmergencyBrakeSettings["rules"] {
  const source = isRecord(raw) ? raw : {};
  return Object.fromEntries(
    BRAKE_RULES.map((rule) => {
      const value = source[rule];
      return [
        rule,
        typeof value === "boolean"
          ? value
          : DEFAULT_EMERGENCY_BRAKE.rules[rule],
      ];
    }),
  ) as EmergencyBrakeSettings["rules"];
}

/** Normalized hosts in first-seen order; each entry that is not a host
 *  pattern is dropped with a warning that gives its position. */
function resolveTrustedHosts(raw: unknown): {
  hosts: string[];
  warnings: string[];
} {
  const hosts = new Set<string>();
  const warnings: string[] = [];
  const entries = Array.isArray(raw) ? (raw as unknown[]) : [];
  for (const [index, entry] of entries.entries()) {
    const host =
      typeof entry === "string" ? normalizeHostPattern(entry) : undefined;
    if (host === undefined) {
      warnings.push(
        `emergencyBrake.trustedHosts[${index}] is not a host pattern and was ignored`,
      );
    } else {
      hosts.add(host);
    }
  }
  return { hosts: [...hosts], warnings };
}

/** Parse the trusted `emergencyBrake` key. Wrong-typed fields keep their
 *  defaults (brake on). */
export function resolveEmergencyBrake(raw: unknown): {
  settings: EmergencyBrakeSettings;
  warnings: string[];
} {
  const source = isRecord(raw) ? raw : {};
  const { hosts, warnings } = resolveTrustedHosts(source.trustedHosts);
  return {
    settings: {
      enabled:
        typeof source.enabled === "boolean"
          ? source.enabled
          : DEFAULT_EMERGENCY_BRAKE.enabled,
      rules: resolveRules(source.rules),
      trustedHosts: hosts,
    },
    warnings,
  };
}
