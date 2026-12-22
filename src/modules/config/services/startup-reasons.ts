import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";

/** The entry of a config resolved without the loader, which names the layer. */
export const INVALID_MODEL = "config model is invalid and was ignored";

export function invalidModelEntry(layer: "global" | "inline"): string {
  return `${layer} ${INVALID_MODEL}`;
}

export function isInvalidModelEntry(entry: string): boolean {
  return (
    entry === INVALID_MODEL ||
    entry === invalidModelEntry("global") ||
    entry === invalidModelEntry("inline")
  );
}

/** The entry of a global file that exists but cannot be used, by read status. */
export const UNUSABLE_GLOBAL_FILE = {
  malformed: "global config file is malformed and was ignored",
  "read-error": "global config file exists but could not be read",
} as const;

function isUnusableFileEntry(entry: string): boolean {
  return (
    entry === UNUSABLE_GLOBAL_FILE.malformed ||
    entry === UNUSABLE_GLOBAL_FILE["read-error"]
  );
}

/** What is read at startup only and can be reported as degraded. */
export type StartupSubject =
  | "the global config file"
  | "the model"
  | "policyRules"
  | "escalationReviewer"
  | "systemOneProvider";

/** In the order a restart entry names them. */
const STARTUP_SUBJECTS: Readonly<
  Record<StartupSubject, (entry: string) => boolean>
> = {
  "the global config file": isUnusableFileEntry,
  "the model": isInvalidModelEntry,
  policyRules: (entry: string): boolean =>
    /^\d+ policy rule\(s\) from /.test(entry),
  escalationReviewer: (entry: string): boolean =>
    /^(global|inline) config escalationReviewer is /.test(entry),
  systemOneProvider: (entry: string): boolean =>
    /^(global|inline) config systemOneProvider is /.test(entry),
};

const SUBJECT_NAMES = Object.keys(STARTUP_SUBJECTS) as StartupSubject[];

/** The startup-only subjects `entries` report, in a fixed order. */
function startupSubjects(entries: readonly string[]): StartupSubject[] {
  return SUBJECT_NAMES.filter((name) => entries.some(STARTUP_SUBJECTS[name]));
}

/** A restart entry that also stops reviews: it names the file or the model,
 *  which decide what reviews and always come first. */
const RESTART_WITHOUT_MODEL =
  /^the (global config file|model)\b.* invalid when OpenCode started; restart OpenCode to use the corrected ones?$/;

/** The one entry that stands in for the entries of `subjects` once the file is
 *  fixed, because what OpenCode loaded at startup stays in use. */
function restartEntry(subjects: readonly StartupSubject[]): string {
  const several = subjects.length > 1;
  const names = several
    ? `${subjects.slice(0, -1).join(", ")} and ${subjects.at(-1)}`
    : subjects.join("");
  return `${names} ${several ? "were" : "was"} invalid when OpenCode started; restart OpenCode to use the corrected ${several ? "ones" : "one"}`;
}

/** The entries about values that a readable file holds and that are read at
 *  startup only. */
export function startupValueEntries(entries: readonly string[] = []): string[] {
  return entries.filter((entry) =>
    startupSubjects([entry]).some((name) => name !== "the global config file"),
  );
}

/** `now`, with one restart entry for the subjects that `atStartup` reports, and
 *  neither `now` nor `settled` covers. */
export function withRestartEntry(
  now: string[] | undefined,
  atStartup: readonly string[] | undefined,
  settled: readonly StartupSubject[],
): string[] | undefined {
  const covered = new Set([...startupSubjects(now ?? []), ...settled]);
  const waiting = startupSubjects(atStartup ?? []).filter(
    (name) => !covered.has(name),
  );
  return waiting.length === 0 ? now : [...(now ?? []), restartEntry(waiting)];
}

/** Why no model may review under `config`, or undefined when one may.
 *  `config.model` then holds a model the user's file does not ask for: the
 *  default, or the one a running session started with. */
export function noModelReason(
  config: Pick<ReviewerConfig, "configDegraded">,
): string | undefined {
  const entries = config.configDegraded ?? [];
  const invalid = entries.find(isInvalidModelEntry);
  if (invalid !== undefined)
    return `${invalid}. Set model to a provider/model ID in the trusted config, and restart OpenCode if it started with the invalid one.`;
  const unusable = entries.find(isUnusableFileEntry);
  if (unusable !== undefined)
    return `${unusable}. Fix the global config file, and restart OpenCode if it started without a usable one.`;
  const restart = entries.find((entry) => RESTART_WITHOUT_MODEL.test(entry));
  return restart === undefined ? undefined : `${restart}.`;
}
