import type { Redirection } from "../capability/models/capability-types.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import { commandName } from "./brake-arguments.ts";
import type { BrakeChecks } from "./brake-checks.ts";
import { requestRedirectsTransport } from "./brake-request-scan.ts";
import { SECRET_EXPORT_TARGETS } from "./brake-transfer-options.ts";
import { hasNoUrl, trustedTransfer } from "./brake-trusted-hosts.ts";

const SECRET_EXPORT_UTILITIES = new Set([
  "curl",
  "wget",
  "nc",
  "ncat",
  "netcat",
  "socat",
]);

/**
 * Obvious credential export through a network utility. Detected structurally —
 * the executable itself must be the network tool — so a quoted mention inside
 * unrelated text (`echo "curl api_key"`, docs, commit messages) does not trip
 * the brake, exactly like the destruction detectors. Wrapper peeling
 * (`sh -c`, `ssh host …`, `sudo …`) still reaches the real executable.
 * A curl or wget that can only reach `checks.trustedHosts`, in a request
 * that cannot send it elsewhere, does not count; a secret read from an
 * input redirection always does.
 */
export function commandExportsSecret(
  command: readonly ShellToken[],
  redirections: readonly Redirection[],
  checks: BrakeChecks,
): boolean {
  const base = commandName(command);
  if (base === undefined || !SECRET_EXPORT_UTILITIES.has(base)) return false;
  if (checks.cutTransfers && hasNoUrl(command)) return false;
  const words = command
    .slice(1)
    .map((token) => token.value)
    .join(" ");
  if (matchesSecret(readInputs(redirections))) return true;
  if (!matchesSecret(words)) return false;
  return !(
    checks.trustedHosts.length > 0 &&
    trustedTransfer(command, checks.trustedHosts) &&
    !requestRedirectsTransport(checks.requestText)
  );
}

/** What the command's input redirections read, as one text. */
export function readInputs(redirections: readonly Redirection[]): string {
  return redirections
    .filter((redirection) => redirection.operator.includes("<"))
    .map((redirection) => redirection.target)
    .join(" ");
}

export function matchesSecret(text: string): boolean {
  return SECRET_EXPORT_TARGETS.some((pattern) => pattern.test(text));
}
