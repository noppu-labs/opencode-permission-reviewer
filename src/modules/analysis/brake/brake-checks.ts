import {
  activeBrakeRules,
  BRAKE_RULES,
  type BrakeRule,
  type EmergencyBrakeSettings,
} from "../../../kernel/emergency-brake-settings.ts";

/** What the brake's detectors consult: the rules in force, the hosts the
 *  credential-export rule trusts, and the text of the whole top-level command
 *  (also for the body commands judged inside it). */
export interface BrakeChecks {
  rules: ReadonlySet<BrakeRule>;
  trustedHosts: readonly string[];
  requestText: string;
  /** Set for the pass that only asks whether the request could redirect a
   *  trusted transfer: no detector runs in it. */
  transportScan?: true;
  /** Set for the readings where a `&>` can cut a transfer off before its
   *  URL: a curl or wget without one sends nothing, unless a wrapper such as
   *  `xargs` adds it. */
  cutTransfers?: boolean;
}

export function brakeChecks(
  settings: EmergencyBrakeSettings,
  requestText: string,
): BrakeChecks {
  return {
    rules: activeBrakeRules(settings),
    trustedHosts: settings.trustedHosts,
    requestText,
  };
}

/** Every rule in force and no trusted host. */
export function allBrakeChecks(requestText: string): BrakeChecks {
  return { rules: new Set(BRAKE_RULES), trustedHosts: [], requestText };
}
