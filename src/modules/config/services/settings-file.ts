import { isRecord } from "../../../utils/is-record.ts";
import {
  type KeySpec,
  PANEL_KEYS,
  type PanelEdit,
  type PanelSettings,
} from "../models/panel-keys.ts";
import { resolveSystemOneProvider } from "../models/system-one-provider-config.ts";
import { parseJsoncStrict } from "./jsonc.ts";
import { readConfigText } from "./layer-read.ts";
import {
  newWarnings,
  resolvePanelSettings,
  samePanelValue,
  validatePanelEdit,
  valueAt,
} from "./panel-settings.ts";
import { isValidEscalationReviewer } from "./reviewer-model.ts";
import {
  configText,
  EMPTY_OBJECT,
  errorMessage,
  loadChange,
  type ReadResult,
  replaceFile,
} from "./settings-file-io.ts";

/** `warnings` are the config warnings the edit adds; ones the file already
 *  had are left out. */
export type PanelWriteResult =
  | { ok: true; settings: PanelSettings; warnings: string[] }
  | { ok: false; message: string };

function notJsonc(path: string, error: unknown): string {
  return `${path} is not valid JSONC (${errorMessage(error)})`;
}

/** The panel settings stored in the global config at `path`, with the
 *  loader's defaults and clamping applied; a missing file gives the defaults.
 *  Synchronous and free of npm imports so the TUI can call it while
 *  rendering. */
export function readSettingsFile(path: string): ReadResult<PanelSettings> {
  const read = readConfigText(path);
  if (read.status === "error") return read;
  if (read.status === "missing") {
    return { status: "missing", settings: resolvePanelSettings({}) };
  }
  try {
    return {
      status: "ok",
      settings: resolvePanelSettings(parseJsoncStrict(configText(read.text))),
    };
  } catch (error) {
    return { status: "error", message: notJsonc(path, error) };
  }
}

/** The first container on `path` that exists but is not an object, named in
 *  the message. The editor never writes inside a value of the wrong type. */
export function containerProblem(
  raw: Record<string, unknown>,
  path: readonly string[],
): string | undefined {
  for (let depth = 1; depth < path.length; depth++) {
    const node = valueAt(raw, path.slice(0, depth));
    if (node !== undefined && !isRecord(node)) {
      return `${path.slice(0, depth).join(".")} is not an object`;
    }
  }
  return undefined;
}

interface Loaded {
  exists: boolean;
  text: string;
  raw: Record<string, unknown>;
}

function load(path: string, key: PanelEdit["key"]): Loaded | string {
  const read = readConfigText(path);
  if (read.status === "error") return read.message;
  const exists = read.status === "ok";
  const text = exists ? configText(read.text) : EMPTY_OBJECT;
  let raw: Record<string, unknown>;
  try {
    raw = parseJsoncStrict(text);
  } catch (error) {
    return notJsonc(path, error);
  }
  const problem = containerProblem(raw, PANEL_KEYS[key].path);
  return problem === undefined ? { exists, text, raw } : `${path}: ${problem}`;
}

/** Where an edit writes: the key's own path, or for an unset the wider path
 *  the key says to remove. */
function editPath(edit: PanelEdit): readonly string[] {
  const spec: KeySpec = PANEL_KEYS[edit.key];
  return edit.kind === "unset" ? (spec.unsetPath ?? spec.path) : spec.path;
}

/** Whether the stored value is already exactly what the edit asks for. A
 *  stored value that is invalid but resolves to the same setting is not. */
function isNoop(raw: Record<string, unknown>, edit: PanelEdit): boolean {
  const stored = valueAt(raw, PANEL_KEYS[edit.key].path);
  return edit.kind === "set" ? stored === edit.value : stored === undefined;
}

function refusedWith(message: string): PanelWriteResult {
  return { ok: false, message };
}

/** The edit as the loader reads the whole file: the key came out as asked, and
 *  an escalation reviewer is still one the loader accepts. */
function problemAfter(
  edited: Record<string, unknown>,
  edit: PanelEdit,
): string | undefined {
  const settings = resolvePanelSettings(edited);
  const stored = valueAt(edited, PANEL_KEYS[edit.key].path);
  if (
    edit.kind === "unset"
      ? stored !== undefined
      : settings[edit.key] !== edit.value
  ) {
    return edit.key === "escalationReviewerModel"
      ? `${edit.key} ${String(edit.kind === "set" ? edit.value : "")} is a System One model on this file's systemOneProvider and would be ignored`
      : `${edit.key} did not come out as requested`;
  }
  if (
    edit.key === "escalationReviewerModel" &&
    edit.kind === "set" &&
    !isValidEscalationReviewer(
      edited.escalationReviewer,
      resolveSystemOneProvider(edited.systemOneProvider),
    )
  ) {
    return "escalationReviewer in the file has a field the loader would reject (variant, outputFormat or timeoutMs); fix it first";
  }
  return undefined;
}

/** The file no longer holds the value the caller based its edit on. */
function changedSince(
  raw: Record<string, unknown>,
  edit: PanelEdit,
  expected: PanelSettings | undefined,
): boolean {
  return (
    expected !== undefined &&
    !samePanelValue(resolvePanelSettings(raw), expected, edit.key)
  );
}

async function apply(
  path: string,
  edit: PanelEdit,
  commit: boolean,
  expected?: PanelSettings,
): Promise<PanelWriteResult> {
  const refused = validatePanelEdit(edit);
  if (refused !== undefined) return refusedWith(refused);
  try {
    // Loaded first so nothing is awaited between reading the file and replacing it.
    const change = await loadChange();
    const loaded = load(path, edit.key);
    if (typeof loaded === "string") return refusedWith(loaded);
    const { exists, text, raw } = loaded;
    if (changedSince(raw, edit, expected)) {
      return { ok: false, message: CHANGED };
    }
    if (isNoop(raw, edit)) {
      return { ok: true, settings: resolvePanelSettings(raw), warnings: [] };
    }
    const edited = change(
      text,
      [...editPath(edit)],
      edit.kind === "set" ? edit.value : undefined,
    );
    const after = parseJsoncStrict(edited);
    const problem = problemAfter(after, edit);
    if (problem !== undefined) return refusedWith(problem);
    if (commit) replaceFile(path, exists ? edited : `${edited}\n`, !exists);
    return {
      ok: true,
      settings: resolvePanelSettings(after),
      warnings: newWarnings(raw, after),
    };
  } catch (error) {
    return refusedWith(errorMessage(error));
  }
}

const CHANGED =
  "the settings file changed while saving; open the section again and retry";

/** Apply one edit to the config file at `path` (the caller passes the global
 *  file), leaving every byte outside the edited value as it was. An edit whose
 *  value is already stored succeeds without touching the file; one the loader
 *  would clamp or drop is refused before anything is written. It does not ask
 *  for confirmation: a caller that confirms a loosening checks `looseningOf`
 *  against a fresh `readSettingsFile`, then passes those settings as
 *  `expected`, and the write is refused if the key no longer holds that value. */
export function writeSetting(
  path: string,
  edit: PanelEdit,
  expected?: PanelSettings,
): Promise<PanelWriteResult> {
  return apply(path, edit, true, expected);
}

/** The validation result `writeSetting` would give, without writing. */
export function previewSetting(
  path: string,
  edit: PanelEdit,
): Promise<PanelWriteResult> {
  return apply(path, edit, false);
}
