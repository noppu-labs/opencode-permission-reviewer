/** The emergency brake's rule families, in the order the menu lists them. */
export type BrakeRule =
  "systemDestruction" | "deviceDestruction" | "credentialExport";

/** A rule is on (`true`), puts the command to the user (`"ask"`), or is off. */
export type BrakeRuleValue = boolean | "ask";

export const BRAKE_RULES: readonly BrakeRule[] = [
  "systemDestruction",
  "deviceDestruction",
  "credentialExport",
];

export interface EmergencyBrakeSettings {
  enabled: boolean;
  rules: Readonly<Record<BrakeRule, BrakeRuleValue>>;
  /** Normalized host patterns (see normalizeHostPattern) whose network
   *  destinations the credential-export rule does not flag. */
  trustedHosts: readonly string[];
}

export const DEFAULT_EMERGENCY_BRAKE: EmergencyBrakeSettings = Object.freeze({
  enabled: true,
  rules: Object.freeze({
    systemDestruction: true,
    deviceDestruction: true,
    credentialExport: true,
  }),
  trustedHosts: Object.freeze([] as string[]),
});

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_PATTERN = new RegExp(`^(\\*\\.)?${LABEL}(\\.${LABEL})+$`);
const ALL_DIGITS = /^\d+$/;

/** A lowercase DNS name with at least two labels, optionally prefixed `*.`
 *  to cover its subdomains. IP literals, ports, schemes and a bare `*` have
 *  no normal form. */
export function normalizeHostPattern(text: string): string | undefined {
  let host = text.trim().toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!HOST_PATTERN.test(host)) return undefined;
  const lastLabel = host.slice(host.lastIndexOf(".") + 1);
  return ALL_DIGITS.test(lastLabel) ? undefined : host;
}

/** The rules in force: none while the brake is off. A rule on `"ask"` is on. */
export function activeBrakeRules(
  settings: EmergencyBrakeSettings,
): ReadonlySet<BrakeRule> {
  return new Set(
    settings.enabled
      ? BRAKE_RULES.filter((rule) => settings.rules[rule] !== false)
      : [],
  );
}

/** The rules set to ask, in menu order; none while the brake is off. */
export function askedBrakeRules(
  settings: EmergencyBrakeSettings,
): readonly BrakeRule[] {
  return settings.enabled
    ? BRAKE_RULES.filter((rule) => settings.rules[rule] === "ask")
    : [];
}

/** The settings with every "ask" turned into true. */
export function withoutAsk(
  settings: EmergencyBrakeSettings,
): EmergencyBrakeSettings {
  const isOn = (rule: BrakeRule): boolean => settings.rules[rule] !== false;
  const rules: Record<BrakeRule, boolean> = {
    systemDestruction: isOn("systemDestruction"),
    deviceDestruction: isOn("deviceDestruction"),
    credentialExport: isOn("credentialExport"),
  };
  return { ...settings, rules };
}

export function sameBrakeSettings(
  a: EmergencyBrakeSettings,
  b: EmergencyBrakeSettings,
): boolean {
  return (
    a.enabled === b.enabled &&
    BRAKE_RULES.every((rule) => a.rules[rule] === b.rules[rule]) &&
    a.trustedHosts.length === b.trustedHosts.length &&
    a.trustedHosts.every((host, index) => host === b.trustedHosts[index])
  );
}
