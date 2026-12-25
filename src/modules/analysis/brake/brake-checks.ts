import {
  activeBrakeRules,
  askedBrakeRules,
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
  /** The rules set to ask, of which only the part that stays refused gives a
   *  reason. Without it every rule gives a reason for all it finds. */
  refusedPart?: AskedRules;
}

/** Collects over all readings of a request, so that one pass gives both
 *  answers. A rule that is in both sets refuses, in whatever order and
 *  reading the two were found. */
export interface AskedRules {
  rules: ReadonlySet<BrakeRule>;
  found: Set<BrakeRule>;
  /** The rules that may not be asked about in this request. */
  barred: Set<BrakeRule>;
  /** How many key names the request text holds (see `keysInText`). */
  textKeys: number;
}

export function askedRules(settings: EmergencyBrakeSettings): AskedRules {
  return {
    rules: new Set(askedBrakeRules(settings)),
    found: new Set(),
    barred: new Set(),
    textKeys: 0,
  };
}

export function brakeChecks(
  settings: EmergencyBrakeSettings,
  requestText: string,
  refusedPart?: AskedRules,
): BrakeChecks {
  return {
    rules: activeBrakeRules(settings),
    trustedHosts: settings.trustedHosts,
    requestText,
    ...(refusedPart && { refusedPart }),
  };
}

/** Every rule in force and no trusted host. */
export function allBrakeChecks(requestText: string): BrakeChecks {
  return { rules: new Set(BRAKE_RULES), trustedHosts: [], requestText };
}
