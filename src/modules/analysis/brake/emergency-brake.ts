import {
  DEFAULT_EMERGENCY_BRAKE,
  type EmergencyBrakeSettings,
} from "../../../kernel/emergency-brake-settings.ts";
import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { keepBodyCommands } from "../capability/heredoc/heredoc-body-collector.ts";
import type { BodyCommands } from "../capability/heredoc/heredoc-body-commands.ts";
import { withScanBudget } from "../capability/heredoc/heredoc-scan-budget.ts";
import { keepBodyScripts } from "../capability/heredoc/heredoc-scripts.ts";
import { reviewedCommand } from "../reviewed-command.ts";
import { MAX_ANALYSIS_INPUT_CHARS } from "../shell/shell-lexer.ts";
import {
  type BodyBudget,
  bodyCommandsReason,
  newBodyBudget,
} from "./brake-body-commands.ts";
import { type BrakeChecks, brakeChecks } from "./brake-checks.ts";
import { heredocTexts } from "./brake-heredoc-texts.ts";
import { logicalLines } from "./brake-logical-lines.ts";
import {
  ANALYSIS_LIMIT_REASON,
  brakeReadingsReason,
} from "./brake-readings.ts";
import { wordHashTexts } from "./brake-word-hashes.ts";

/*
 * Deterministic emergency brake.
 *
 * Inspects a pending bash command for *unmistakable* broad destruction or
 * obvious credential export and rejects it before any model call. Everything
 * ambiguous is left to the reviewer.
 *
 * Root destruction is detected with a quote-aware, wrapper-aware shell lexer
 * (see shell-scanner.ts and shell-effective-commands.ts) so that privilege
 * prefixes (`sudo`, `doas`, `env`, `command`, …), absolute binary paths
 * (`/bin/rm`, `/usr/bin/rm`), combined or separated flags (`-rf`, `-r -f`,
 * `--recursive --force`), end-of-options (`--`), and command-string forms
 * (`sh -c '…'`, `su -c …`, `ssh host …`, `watch …`, `busybox rm …`,
 * `chroot root …`) are peeled before judging the executable.
 *
 * It deliberately does NOT expand variables or globs. Those remain the
 * reviewer's job; the brake only catches literal, unambiguous `rm -rf /`-style
 * root destruction (target resolves to `/`). The commands that the
 * substitutions of an unquoted heredoc body run are the exception: bash runs
 * them, so each is judged as a command of its own, to MAX_BODY_DEPTH levels of
 * nested bodies. So is the script a shell or ssh reads from a heredoc or
 * here-string, after the body commands. A body the scan cannot read to its
 * end, a script that was not recorded, or more body commands and scripts than
 * one request's budget, gives the analysis limit. Such a check only adds
 * blocks after the checks above allow.
 *
 * Each reading of the command is lexed and destructured under its own
 * analysis budget (input size, tokens, depth, re-lexed text, and total
 * effective commands). When any limit is hit, the brake rejects with a
 * resource-limit reason of its own: the command was NOT proven destructive,
 * only unanalyzable within bounds, and downstream gates must not confuse the
 * two.
 *
 * The checks in brake-readings.ts run under six quote readings. The first
 * is the lexer's own bash reading in its finder form: it decodes `$'…'` and
 * `$"…"` words to the values the shell gives them, and steps over a
 * substitution body as one unit, keeping the end the end-finder gives even
 * where the plain bash reading reads a heredoc in a double parenthesis the
 * previous way.
 * The rescan reading decodes quotes the same way but scans a substitution
 * body's text in place, as the release before that step did. The undecoded
 * reading keeps those words as written, as the default reading did before
 * this change. The previous release's quote reading ends a `$'…'` string at
 * its first `'`. The brake runs each heredoc reading under all six (the
 * last two only when the text has a backslash), so a command any of them
 * blocks stays blocked. The last two read as the first does but decode
 * `$'…'` words the way zsh and bash 3.2 do.
 *
 * In all six a `#` right after a `)` starts a comment, as after a subshell.
 * The shell reads it as part of the word when the `)` ends a substitution. So
 * when the six give no reason, they run again on the texts of
 * brake-word-hashes.ts, which have a plain character in place of that `#`.
 */

/** The brake's reason to reject `request` under `settings`, if any. A rule
 *  that is off stops its detectors only; the analysis limit below holds
 *  whatever the settings say. */
export function emergencyBrakeReason(
  request: PermissionRequest,
  settings: EmergencyBrakeSettings = DEFAULT_EMERGENCY_BRAKE,
): string | undefined {
  if (request.permission !== "bash") return;
  const command = reviewedCommand(request);

  // Resource limits come first and are their own outcome: an input the static
  // analysis cannot finish is rejected for THAT reason, before any lexing or
  // detector runs, and is never described as detected destruction.
  if (command.length > MAX_ANALYSIS_INPUT_CHARS) return ANALYSIS_LIMIT_REASON;
  return textReason(command, settings) ?? wordHashReason(command, settings);
}

/** The first reason for `command` read with a `#` after a substitution or an
 *  array as part of the word. It is asked last and has budgets of its own, so
 *  it can only add a stop. It gives no analysis limit, as every other reading
 *  was finished: past a limit it judges line by line. */
function wordHashReason(
  command: string,
  settings: EmergencyBrakeSettings,
): string | undefined {
  for (const text of wordHashTexts(command)) {
    const reason = textReason(text, settings);
    const found =
      reason === ANALYSIS_LIMIT_REASON
        ? changedLinesReason(command, text, settings)
        : reason;
    if (found !== undefined) return found;
  }
}

/** The first reason, other than the analysis limit, among the lines of
 *  `text` that `command` does not have. No host is trusted, as the whole text
 *  could not be checked for a redirected transfer. */
function changedLinesReason(
  command: string,
  text: string,
  settings: EmergencyBrakeSettings,
): string | undefined {
  const lines = new Set(logicalLines(text));
  for (const line of logicalLines(command)) lines.delete(line);
  for (const line of lines) {
    const reason = textReason(line, { ...settings, trustedHosts: [] });
    if (reason !== undefined && reason !== ANALYSIS_LIMIT_REASON) return reason;
  }
}

/** The first reason among the readings that take a `#` right after a `)` as
 *  the start of a comment. */
function textReason(
  command: string,
  settings: EmergencyBrakeSettings,
): string | undefined {
  const checks = brakeChecks(settings, command);
  const trusted = trustedHostsInForce(command, checks)
    ? checks
    : { ...checks, trustedHosts: [] };
  return withScanBudget(command.length, () =>
    commandReason(command, 0, newBodyBudget(), trusted),
  );
}

/** Whether the trusted hosts can skip anything: the credential-export rule is
 *  in force, there are hosts, and nothing in the request could redirect a
 *  trusted transfer. */
function trustedHostsInForce(command: string, checks: BrakeChecks): boolean {
  return (
    checks.trustedHosts.length > 0 &&
    checks.rules.has("credentialExport") &&
    !transportTampered(command, checks)
  );
}

/** Whether any reading or body command of `command` could redirect a
 *  trusted transfer; a pass that hits a limit counts as one that could. */
function transportTampered(command: string, checks: BrakeChecks): boolean {
  return (
    withScanBudget(command.length, () =>
      commandReason(command, 0, newBodyBudget(), {
        ...checks,
        transportScan: true,
      }),
    ) !== undefined
  );
}

/** The reason the brake gives for `command`, a command at `depth`: the
 *  readings checks first, then the commands its heredoc bodies run, each
 *  judged here at depth + 1 under the request's one `budget` and `checks`. A
 *  body command keeps the heredoc placeholders of the text it came from, so it
 *  reads them in the `scripts` that text recorded. */
function commandReason(
  command: string,
  depth: number,
  budget: BodyBudget,
  checks: BrakeChecks,
  scripts?: Map<string, string[]>,
): string | undefined {
  const bodies: BodyCommands = {
    commands: [],
    unresolved: false,
    ...(scripts && { scripts }),
  };
  const { extraction, allOperatorsScripts } = heredocTexts(command);
  keepBodyCommands(bodies, extraction.bodyCommands, extraction.bodyUnresolved);
  keepBodyScripts(bodies, extraction.scripts);
  keepBodyScripts(bodies, allOperatorsScripts);
  const reason = readingsReason(command, bodies, checks);
  if (reason !== undefined) return reason;
  const judge = (body: string, level: number): string | undefined =>
    commandReason(body, level, budget, checks, bodies.scripts);
  return (
    bodyCommandsReason(
      bodies.commands,
      bodies.unresolved,
      depth + 1,
      judge,
      budget,
    ) ??
    bodyCommandsReason(
      bodies.feeds?.commands ?? [],
      bodies.feeds?.unresolved ?? false,
      depth + 1,
      judge,
      budget,
    )
  );
}

/** Every check also runs under the rescan, undecoded and previous quote
 *  readings, even without a `$'` in the text: a command string the wrappers
 *  re-lex can get one from escapes. The rescan reading keeps the brake at
 *  least as strict as the release before the substitution step, and the
 *  undecoded reading as strict as the previous release, on every input. */
function readingsReason(
  command: string,
  bodies: BodyCommands,
  checks: BrakeChecks,
): string | undefined {
  return (
    brakeReadingsReason(command, "finder", bodies, checks) ??
    brakeReadingsReason(command, "rescan", bodies, checks) ??
    brakeReadingsReason(command, "undecoded", bodies, checks) ??
    brakeReadingsReason(command, "previous", bodies, checks) ??
    // Every shell-dependent escape needs a backslash in the source text.
    (command.includes("\\")
      ? (brakeReadingsReason(command, "zsh", bodies, checks) ??
        brakeReadingsReason(command, "bash32", bodies, checks))
      : undefined)
  );
}
