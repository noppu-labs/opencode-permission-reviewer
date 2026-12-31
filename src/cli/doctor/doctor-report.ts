// The `doctor` report's shape and its human rendering on stderr.
import {
  askedBrakeRules,
  BRAKE_RULES,
} from "../../kernel/emergency-brake-settings.ts";
import {
  type ReviewerConfig,
  SESSION_MODEL,
} from "../../kernel/reviewer-config.ts";
import type { SourceInfo } from "../../modules/config/controllers/config-sources.ts";
import { resolveSystemOneProvider } from "../../modules/config/models/system-one-provider-config.ts";
import { shownKeyVariable } from "../../modules/config/services/provider-loosening.ts";
import { isRecord } from "../../utils/is-record.ts";

/** The base URL's origin only, never its path; never a key. */
export interface DoctorSystemOneProvider {
  providerID: string;
  modelIDs: string[] | null;
  baseURLOrigin: string | null;
  baseURLSource:
    | "systemOneProvider.baseURL"
    | "host provider config (read at review time)";
  /** Masked unless it is plainly a name: people paste this report into issues. */
  apiKeyEnv: string | null;
  /** Where the key comes from, as a fixed phrase; neither the key nor the
   *  variable's name is part of it. */
  keySource: "apiKeyEnv" | "host provider settings (read at review time)";
  allowInsecureHTTP: boolean;
}

export function doctorSystemOneProvider(
  provider: ReviewerConfig["systemOneProvider"],
): DoctorSystemOneProvider | null {
  if (!provider) return null;
  return {
    providerID: provider.providerID,
    modelIDs: provider.modelIDs ?? null,
    baseURLOrigin: provider.baseURL ? new URL(provider.baseURL).origin : null,
    baseURLSource: provider.baseURL
      ? "systemOneProvider.baseURL"
      : "host provider config (read at review time)",
    apiKeyEnv: provider.apiKeyEnv ? shownKeyVariable(provider.apiKeyEnv) : null,
    keySource: provider.apiKeyEnv
      ? "apiKeyEnv"
      : "host provider settings (read at review time)",
    allowInsecureHTTP: provider.allowInsecureHTTP ?? false,
  };
}

/** The status a running host reports. The host sends `baseURL` and `apiKeyEnv`
 *  whole, so its provider settings are given in the report's own shape. */
export function doctorRuntime(status: unknown): unknown {
  if (!isRecord(status) || !isRecord(status.settings)) return status ?? null;
  const { systemOneProvider } = status.settings;
  if (systemOneProvider === undefined) return status;
  return {
    ...status,
    settings: {
      ...status.settings,
      systemOneProvider:
        doctorSystemOneProvider(resolveSystemOneProvider(systemOneProvider)) ??
        "not shown: not a valid provider",
    },
  };
}

export interface DoctorReport {
  mode: "connected" | "local-only";
  host: { binaryVersion: string | null; runtime: unknown };
  version: {
    package: string | undefined;
    opencodeRange: string;
    runtime: string;
  };
  config: {
    global: SourceInfo;
    project: SourceInfo;
    model: ReviewerConfig["model"];
    enforcementMode: ReviewerConfig["enforcementMode"];
    repositoryTrust: ReviewerConfig["repositoryTrust"];
    policyRuleCount: number;
    effectivePolicyHash: string;
    emergencyBrake: ReviewerConfig["emergencyBrake"];
    systemOneProvider: DoctorSystemOneProvider | null;
    configWarnings: string[];
    configDegraded: string[];
  };
  audit: { path: string; writable: boolean; error?: string };
}

function doctorModel(model: string): string {
  return model === SESSION_MODEL
    ? `${model} (each review uses the main session's model)`
    : model;
}

export function printDoctorHuman(report: DoctorReport): void {
  const { config, audit } = report;
  console.error(
    `opencode-permission-reviewer doctor ${report.version.package}`,
  );
  console.error(`diagnostic mode: ${report.mode}`);
  console.error(`version`);
  console.error(`  package:    ${report.version.package}`);
  console.error(
    `  opencode:   ${report.version.opencodeRange} (engines.opencode)`,
  );
  console.error(`  runtime:    ${report.version.runtime}`);
  console.error(`config`);
  console.error(`  global:     ${fmtSource(config.global)}`);
  console.error(`  project:    ${fmtSource(config.project)}`);
  // Always printed: doctor cannot tell whether OpenCode passes the plugin any.
  console.error(
    "  options:    inline plugin options are not read here; warnings about them are on OpenCode's stderr, and on V2 in doctor --endpoint <url> --json",
  );
  console.error(`  model:      ${doctorModel(config.model)}`);
  // The mode gates declarative rules only; the reviewer still auto-allows or denies.
  const modeNote =
    config.enforcementMode === "observe"
      ? "declarative rules audited only; reviewer auto-allow/deny remains active"
      : "declarative rules enforced; reviewer decisions unchanged";
  console.error(`  mode:       ${config.enforcementMode} (${modeNote})`);
  console.error(`  trust:      ${config.repositoryTrust}`);
  console.error(
    `  rules:      ${config.policyRuleCount} (effectivePolicyHash: ${config.effectivePolicyHash})`,
  );
  const brake = config.emergencyBrake;
  const rulesOff = BRAKE_RULES.filter((rule) => brake.rules[rule] === false);
  const rulesOnAsk = askedBrakeRules(brake);
  const askNote =
    rulesOnAsk.length > 0
      ? `; rules on ask: ${rulesOnAsk.join(", ")} (on before OpenCode 2.4.4)`
      : "";
  console.error(
    `  emergency brake: ${brake.enabled ? "on" : "off"}; rules off: ${rulesOff.join(", ") || "none"}${askNote}; trusted hosts: ${brake.trustedHosts.length}`,
  );
  const generic = config.systemOneProvider;
  if (generic) {
    console.error(
      `  system one: ${generic.providerID}  models: ${generic.modelIDs?.join(", ") ?? "all"}  base URL: ${generic.baseURLOrigin ?? "host provider config"}  key env: ${generic.apiKeyEnv ?? "host provider config"}`,
    );
    if (generic.allowInsecureHTTP)
      console.error("  system one: plain http allowed");
    console.error(`  system one: key from ${generic.keySource}`);
  }
  printEntries("warning", config.configWarnings);
  printEntries("degraded", config.configDegraded);
  console.error(`audit`);
  console.error(`  path:       ${audit.path}`);
  console.error(
    `  writable:   ${audit.writable ? "yes" : "no"}${audit.error ? ` (${audit.error})` : ""}`,
  );
}

/** One labelled line per entry, so a healthy config prints none. */
function printEntries(label: string, entries: string[]): void {
  for (const entry of entries) {
    console.error(`  ${`${label}:`.padEnd(12)}${entry}`);
  }
}

function fmtSource(s: SourceInfo): string {
  return `${s.path}  exists=${s.exists ? "yes" : "no"}  sha256=${s.sha256 ?? "-"}`;
}
