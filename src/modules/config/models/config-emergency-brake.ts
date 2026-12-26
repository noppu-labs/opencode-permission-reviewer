import {
  askedBrakeRules,
  BRAKE_RULES,
  DEFAULT_EMERGENCY_BRAKE,
  type EmergencyBrakeSettings,
  normalizeHostPattern,
  withoutAsk,
} from "../../../kernel/emergency-brake-settings.ts";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { isRecord } from "../../../utils/is-record.ts";

function resolveRules(raw: unknown): EmergencyBrakeSettings["rules"] {
  const source = isRecord(raw) ? raw : {};
  return Object.fromEntries(
    BRAKE_RULES.map((rule) => {
      const value = source[rule];
      return [
        rule,
        typeof value === "boolean" || value === "ask"
          ? value
          : DEFAULT_EMERGENCY_BRAKE.rules[rule],
      ];
    }),
  ) as EmergencyBrakeSettings["rules"];
}

/** Normalized hosts in first-seen order; each entry that is not a host
 *  pattern is dropped with a warning. */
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

/** `config` with the brake `settings` for a host that can or cannot ask. A
 *  host that cannot ask counts every "ask" rule as on and adds a warning for
 *  each. */
export function withBrakeForHost(
  config: ReviewerConfig,
  settings: EmergencyBrakeSettings,
  canAsk: boolean,
): ReviewerConfig {
  if (canAsk) return { ...config, emergencyBrake: settings };
  const warnings = askedBrakeRules(settings).map(
    (rule) =>
      `emergencyBrake.rules.${rule} "ask" needs OpenCode 2.4.4 or later and counts as on`,
  );
  return {
    ...config,
    emergencyBrake: withoutAsk(settings),
    ...(warnings.length === 0
      ? {}
      : { configWarnings: [...(config.configWarnings ?? []), ...warnings] }),
  };
}
