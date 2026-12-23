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

export function policyRulesEntry(
  count: number,
  source: string,
  problem: string,
): string {
  return `${count} policy rule(s) from ${source} ${problem}`;
}

function isPolicyRulesEntry(entry: string): boolean {
  return /^\d+ policy rule\(s\) from /.test(entry);
}

const LOST_FILE =
  " config file is missing or unusable since it was last read; the last good live settings stay in force";

/** The entry of a file that was readable, or present, and no longer is. */
export function lostFileEntry(layer: "global" | "project"): string {
  return `${layer}${LOST_FILE}`;
}

function isLostFileEntry(entry: string): boolean {
  return (
    entry === lostFileEntry("global") || entry === lostFileEntry("project")
  );
}

/** A setting read at startup only that is ignored when it is invalid. */
type IgnoredSetting = "escalationReviewer" | "systemOneProvider";

export function ignoredSettingEntry(
  layer: "global" | "inline",
  setting: IgnoredSetting,
  problem: string,
): string {
  return `${layer} config ${setting} ${problem}`;
}

function isIgnoredSettingEntry(
  entry: string,
  setting: IgnoredSetting,
): boolean {
  return (
    entry.startsWith(ignoredSettingEntry("global", setting, "")) ||
    entry.startsWith(ignoredSettingEntry("inline", setting, ""))
  );
}

/** What can wait for a restart: the global file, and each startup-only setting
 *  that is reported when invalid. */
export type StartupSubject =
  "the global config file" | "the model" | "policyRules" | IgnoredSetting;

/** In the order a restart entry names them. */
const STARTUP_SUBJECTS: Readonly<
  Record<StartupSubject, (entry: string) => boolean>
> = {
  "the global config file": isUnusableFileEntry,
  "the model": isInvalidModelEntry,
  policyRules: isPolicyRulesEntry,
  escalationReviewer: (entry: string): boolean =>
    isIgnoredSettingEntry(entry, "escalationReviewer"),
  systemOneProvider: (entry: string): boolean =>
    isIgnoredSettingEntry(entry, "systemOneProvider"),
};

const SUBJECT_NAMES = Object.keys(STARTUP_SUBJECTS) as StartupSubject[];

function startupSubjects(entries: readonly string[]): StartupSubject[] {
  return SUBJECT_NAMES.filter((name) => entries.some(STARTUP_SUBJECTS[name]));
}

/** Holds for a value applied while OpenCode runs and for one read at startup. */
export const RESTART_IF_STILL_OFF =
  "restart OpenCode if approval stays off after the fix";

const NEEDS_RESTART =
  " when OpenCode started; restart OpenCode to load the current config";

/** The one entry that stands in for the entries of `subjects` until OpenCode
 *  restarts or a readable global file asks for what is loaded. */
function restartEntry(subjects: readonly StartupSubject[]): string {
  const invalid = subjects.filter((name) => name !== "the global config file");
  const names = [invalid.slice(0, -1).join(", "), ...invalid.slice(-1)]
    .filter((part) => part !== "")
    .join(" and ");
  const parts = [
    ...(invalid.length < subjects.length
      ? ["the global config file was unusable"]
      : []),
    ...(names === ""
      ? []
      : [`${names} ${invalid.length > 1 ? "were" : "was"} invalid`]),
  ];
  return `${parts.join(" and ")}${NEEDS_RESTART}`;
}

export function isRestartEntry(entry: string): boolean {
  return entry.endsWith(NEEDS_RESTART);
}

/** The file and the model decide what reviews. An entry that waits for either
 *  names it first. */
function isRestartWithoutModel(entry: string): boolean {
  return (
    isRestartEntry(entry) && /^the (global config file|model)\b/.test(entry)
  );
}

/** The entries about startup-only settings, without those about the file
 *  itself. */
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

/** Why no model may review under `config`, or undefined when one may: the
 *  global file is unusable, the `model` is invalid, or either was at startup
 *  and a restart is due. An unusable file comes first, because it is the one to
 *  fix now. A lost file is named with the restart, because restoring it can make
 *  the restart unnecessary. */
export function noModelReason(
  config: Pick<ReviewerConfig, "configDegraded">,
): string | undefined {
  const entries = config.configDegraded ?? [];
  const unusable = entries.find(isUnusableFileEntry);
  if (unusable !== undefined)
    return `${unusable}. Fix the global config file, and restart OpenCode if it started with a problem in it.`;
  const invalid = entries.find(isInvalidModelEntry);
  if (invalid !== undefined)
    return `${invalid}. Set model to a provider/model ID in the trusted config, and restart OpenCode if it started with a problem in it.`;
  const restart = entries.find(isRestartWithoutModel);
  return restart === undefined
    ? undefined
    : `${[restart, ...entries.filter(isLostFileEntry)].join("; ")}.`;
}
