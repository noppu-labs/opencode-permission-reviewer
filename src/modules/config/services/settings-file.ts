import { isRecord } from "../../../utils/is-record.ts";
import {
  PANEL_KEYS,
  type PanelEdit,
  type PanelSettings,
} from "../models/panel-keys.ts";
import { parseJsoncStrict } from "./jsonc.ts";
import { readConfigText } from "./layer-read.ts";
import { resolvePanelSettings, validatePanelEdit } from "./panel-settings.ts";
import {
  configText,
  EMPTY_OBJECT,
  errorMessage,
  loadChange,
  replaceFile,
} from "./settings-file-io.ts";

type ReadResult =
  | { status: "ok" | "missing"; settings: PanelSettings }
  | { status: "error"; message: string };

type WriteResult =
  | { ok: true; settings: PanelSettings }
  | { ok: false; message: string };

function notJsonc(path: string, error: unknown): string {
  return `${path} is not valid JSONC (${errorMessage(error)})`;
}

/** The panel settings stored in the global config at `path`, with the
 *  loader's defaults and clamping applied; a missing file gives the defaults.
 *  Synchronous and free of npm imports so the TUI can call it while
 *  rendering. */
export function readSettingsFile(path: string): ReadResult {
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

function valueAt(root: unknown, path: readonly string[]): unknown {
  let node = root;
  for (const step of path) {
    if (!isRecord(node)) return undefined;
    node = node[step];
  }
  return node;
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

/** Whether the stored value is already exactly what the edit asks for. A
 *  stored value that is invalid but resolves to the same setting is not. */
function isNoop(raw: Record<string, unknown>, edit: PanelEdit): boolean {
  const stored = valueAt(raw, PANEL_KEYS[edit.key].path);
  return edit.kind === "set" ? stored === edit.value : stored === undefined;
}

function outcome(
  edited: Record<string, unknown>,
  edit: PanelEdit,
): WriteResult {
  const settings = resolvePanelSettings(edited);
  const stored = valueAt(edited, PANEL_KEYS[edit.key].path);
  const asRequested =
    edit.kind === "set"
      ? settings[edit.key] === edit.value
      : stored === undefined;
  return asRequested
    ? { ok: true, settings }
    : { ok: false, message: `${edit.key} did not come out as requested` };
}

async function apply(
  path: string,
  edit: PanelEdit,
  commit: boolean,
): Promise<WriteResult> {
  const refused = validatePanelEdit(edit);
  if (refused !== undefined) return { ok: false, message: refused };
  try {
    const loaded = load(path, edit.key);
    if (typeof loaded === "string") return { ok: false, message: loaded };
    const { exists, text, raw } = loaded;
    if (isNoop(raw, edit)) {
      return { ok: true, settings: resolvePanelSettings(raw) };
    }
    const edited = (await loadChange())(
      text,
      [...PANEL_KEYS[edit.key].path],
      edit.kind === "set" ? edit.value : undefined,
    );
    const result = outcome(parseJsoncStrict(edited), edit);
    if (result.ok && commit) {
      replaceFile(path, exists ? edited : `${edited}\n`, !exists);
    }
    return result;
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}

/** Apply one edit to the global config at `path`, leaving every byte outside
 *  the edited value (comments, trailing commas, other keys) as it was. An edit
 *  whose value is already stored succeeds without touching the file; one the
 *  loader would clamp or drop is refused before anything is written. */
export function writeSetting(
  path: string,
  edit: PanelEdit,
): Promise<WriteResult> {
  return apply(path, edit, true);
}

/** The result `writeSetting` would give, without writing. */
export function previewSetting(
  path: string,
  edit: PanelEdit,
): Promise<WriteResult> {
  return apply(path, edit, false);
}
