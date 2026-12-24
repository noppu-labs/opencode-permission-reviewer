import type { BrakeRule } from "../../../kernel/emergency-brake-settings.ts";
import type { BodyCommands } from "../capability/heredoc/heredoc-body-commands.ts";
import type { HeredocReading, ShellQuoting } from "../shell/shell-lex-state.ts";
import { analyzeSegments } from "./brake-analyzed-segments.ts";
import { allBrakeChecks, type BrakeChecks } from "./brake-checks.ts";
import { judgeReading } from "./brake-detectors.ts";
import { heredocTexts } from "./brake-heredoc-texts.ts";
import { logicalLines } from "./brake-logical-lines.ts";
import { segmentsTamperTransport } from "./brake-transport-tamper.ts";

const ROOT_DESTRUCTION_REASON =
  "Emergency brake: command contains unmistakable broad system destruction.";
export const SECRET_EXPORT_REASON =
  "Emergency brake: command appears to export credential material through a network utility.";
const REASONS: Readonly<Record<BrakeRule, string>> = {
  systemDestruction: ROOT_DESTRUCTION_REASON,
  deviceDestruction: ROOT_DESTRUCTION_REASON,
  credentialExport: SECRET_EXPORT_REASON,
};
/** The transport pass's finding; never a reason the brake gives. */
const TRANSPORT_TAMPER_FINDING =
  "The request could redirect a trusted transfer.";
export const ANALYSIS_LIMIT_REASON =
  "Emergency brake: command exceeded the static analysis budget (input size, token count, or command-string expansion). Split the command into smaller steps and retry. This is a resource limit, not a detected destruction.";

/** The first destructive or secret-export reason among the detectors `checks`
 *  has in force, run on one body-free reading of the command. The analysis
 *  limit is not a rule: it holds whatever `checks` says. */
function detectorReason(
  sanitizedCommand: string,
  reading: HeredocReading,
  quoting: ShellQuoting,
  bodies: BodyCommands | undefined,
  checks: BrakeChecks,
): string | undefined {
  const analyzed = analyzeSegments(sanitizedCommand, reading, quoting, bodies);
  if (analyzed === undefined) return ANALYSIS_LIMIT_REASON;
  if (checks.transportScan)
    return segmentsTamperTransport(analyzed, checks.requestText)
      ? TRANSPORT_TAMPER_FINDING
      : undefined;
  const rule = judgeReading({ text: sanitizedCommand, analyzed, checks });
  return rule && REASONS[rule];
}

/** The first line of `command` whose detectors block on their own. A line
 *  that exceeds the analysis budget alone is skipped: the whole command's
 *  limit was already checked by the caller. */
function linesReason(
  command: string,
  quoting: ShellQuoting,
  bodies: BodyCommands | undefined,
  checks: BrakeChecks,
): string | undefined {
  for (const line of logicalLines(command)) {
    const reason = detectorReason(line, "default", quoting, bodies, checks);
    if (reason !== undefined && reason !== ANALYSIS_LIMIT_REASON) return reason;
  }
}

/** The brake's checks on every reading of `command`, lexed under `quoting`.
 *  Text the scan leaves inline is lexed as commands, so a body read under one
 *  reading can hide a later line from another. The brake checks the default
 *  reading, the reading that collapses every operator, and the heredoc
 *  reading the previous release used; each distinct text is checked once.
 *  The commands that heredoc bodies inside substitutions and command strings
 *  run are added to `bodies`, when given. `checks` says which rules are in
 *  force; by default all of them. */
export function brakeReadingsReason(
  command: string,
  quoting: ShellQuoting,
  bodies?: BodyCommands,
  checks: BrakeChecks = allBrakeChecks(command),
): string | undefined {
  // Heredoc bodies are shell input data, not command segments. Analyze the
  // body-free form so quoted payloads cannot trigger false destructive-command
  // matches; dynamic expansions remain visible to the reviewer evidence.
  const { extraction, allOperators, legacy } = heredocTexts(command);
  const readings = new Set([extraction.sanitizedCommand, allOperators]);
  for (const text of readings) {
    const reason = detectorReason(text, "default", quoting, bodies, checks);
    if (reason !== undefined) return reason;
  }
  // The previous release's heredoc reading, its substitutions re-lexed the same way.
  const legacyReason = readsLikeDefault(legacy, readings)
    ? undefined
    : detectorReason(legacy, "legacy", quoting, bodies, checks);
  if (legacyReason !== undefined) return legacyReason;
  // A body that never ends takes every later line with it, and a heredoc in a
  // substitution or backticks may end where the scan's reading and the
  // shell's differ. In either case the brake also checks the command as
  // written, and each of its lines on its own. Only the default reading decides
  // this: the all-operators reading opens starts the shell does not read.
  if (extraction.unterminated || extraction.framed)
    return (
      detectorReason(command, "default", quoting, bodies, checks) ??
      linesReason(command, quoting, bodies, checks)
    );
}

/** Whether the previous release's heredoc reading of `text` is one the
 *  default reading already checked. The two read only heredocs apart, and a
 *  text with no `<` holds none; with no backslash either, no escape in it can
 *  make one in a command string read from it. */
function readsLikeDefault(text: string, checked: ReadonlySet<string>): boolean {
  return checked.has(text) && !text.includes("<") && !text.includes("\\");
}
