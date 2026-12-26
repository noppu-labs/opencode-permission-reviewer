// The brake's answer for one request when a rule may be set to ask: refuse, ask the user, or nothing.

import {
  BRAKE_RULES,
  type BrakeRule,
  DEFAULT_EMERGENCY_BRAKE,
  type EmergencyBrakeSettings,
} from "../../../kernel/emergency-brake-settings.ts";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { type AskedRules, askedRules } from "./brake-checks.ts";
import { ANALYSIS_LIMIT_REASON } from "./brake-readings.ts";
import { refusalReason } from "./emergency-brake.ts";

export interface BrakeRefusal {
  readonly action: "deny";
  readonly reason: string;
}

export interface BrakeAsk {
  readonly action: "ask";
  readonly rules: readonly BrakeRule[];
  readonly reason: string;
}

export type BrakeFinding = BrakeRefusal | BrakeAsk;

/** What the user is told, never with a part of the command in it. */
const QUESTIONS: Readonly<Record<BrakeRule, string>> = {
  systemDestruction:
    "Emergency brake, system destruction: this command searches the whole system and deletes what it finds. Check what it matches.",
  deviceDestruction:
    "Emergency brake, device destruction: this command writes to a disk or partition. Check that it is the one you mean. Its data cannot be recovered.",
  credentialExport:
    "Emergency brake, credential export: this command carries a key or its name, and I could not confirm that it goes only to a trusted host. Check that the key belongs to that host.",
};

/** What the brake finds in `request`. A refusal in any reading of the command,
 *  or in any command its heredoc bodies run, wins over every question. */
export function brakeFinding(
  request: PermissionRequest,
  settings: EmergencyBrakeSettings = DEFAULT_EMERGENCY_BRAKE,
): BrakeFinding | undefined {
  const asked = askedRules(settings);
  const refusal = refusalOrLimit(request, settings, asked);
  if (refusal !== undefined) return { action: "deny", reason: refusal };
  if (asked.found.size === 0) return undefined;
  const rules = BRAKE_RULES.filter((rule) => asked.found.has(rule));
  return {
    action: "ask",
    rules,
    reason: rules.map((rule) => QUESTIONS[rule]).join(" "),
  };
}

/** A command the analysis fails on was not read to its end. When a rule asks,
 *  it is refused like one over the analysis limit; otherwise the error goes to
 *  the caller, as with `emergencyBrakeReason`. */
function refusalOrLimit(
  request: PermissionRequest,
  settings: EmergencyBrakeSettings,
  asked: AskedRules,
): string | undefined {
  if (asked.rules.size === 0) return refusalReason(request, settings);
  try {
    return refusalReason(request, settings, asked);
  } catch {
    return ANALYSIS_LIMIT_REASON;
  }
}
