import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  type BrakeRule,
  DEFAULT_EMERGENCY_BRAKE,
  type EmergencyBrakeSettings,
} from "../../../kernel/emergency-brake-settings.ts";
import { isRecord } from "../../../utils/is-record.ts";
import { resolveEmergencyBrake } from "../models/config-emergency-brake.ts";
import {
  type Change,
  editedText,
  isNoop,
  normalizedEdit,
  shapeProblem,
} from "./brake-settings-edit.ts";
import { parseJsoncStrict } from "./jsonc.ts";
import { readConfigText } from "./layer-read.ts";

export type BrakeSettingsEdit =
  | { kind: "enabled"; value: boolean }
  | { kind: "rule"; rule: BrakeRule; value: boolean }
  | { kind: "addHost"; host: string }
  | { kind: "removeHost"; host: string };

type ReadResult =
  | { status: "ok" | "missing"; settings: EmergencyBrakeSettings }
  | { status: "error"; message: string };

type WriteResult =
  | { ok: true; settings: EmergencyBrakeSettings }
  | { ok: false; message: string };

const EMPTY_OBJECT = "{}";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function configText(text: string): string {
  return text.trim() === "" ? EMPTY_OBJECT : text;
}

/** The brake settings stored in the global config at `path`; a missing file
 *  gives the defaults. Synchronous and free of npm imports so the TUI can
 *  call it while rendering. */
export function readBrakeSettingsFile(path: string): ReadResult {
  const read = readConfigText(path);
  if (read.status === "error") return read;
  if (read.status === "missing") {
    return { status: "missing", settings: DEFAULT_EMERGENCY_BRAKE };
  }
  try {
    const raw = parseJsoncStrict(configText(read.text));
    return {
      status: "ok",
      settings: resolveEmergencyBrake(raw.emergencyBrake).settings,
    };
  } catch (error) {
    return {
      status: "error",
      message: `${path} is not valid JSONC (${errorMessage(error)})`,
    };
  }
}

/** Write `text` to `path` through a fresh exclusive temp file in the same
 *  directory, then rename it over the target. */
function replaceFile(path: string, text: string, create: boolean): void {
  if (create) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Apply one edit to the `emergencyBrake` key of the global config at `path`,
 *  leaving every byte outside the edited value (comments, trailing commas,
 *  other keys) as it was. An edit that changes nothing succeeds without
 *  touching the file. */
export async function writeBrakeSettings(
  path: string,
  edit: BrakeSettingsEdit,
): Promise<WriteResult> {
  const planned = normalizedEdit(edit);
  if (typeof planned === "string") return { ok: false, message: planned };
  try {
    return await applyEdit(path, planned);
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}

interface LoadedConfig {
  exists: boolean;
  text: string;
  brake: unknown;
}

function loadConfig(path: string): LoadedConfig | string {
  const read = readConfigText(path);
  if (read.status === "error") return read.message;
  const exists = read.status === "ok";
  const text = exists ? configText(read.text) : EMPTY_OBJECT;
  let brake: unknown;
  try {
    brake = parseJsoncStrict(text).emergencyBrake;
  } catch (error) {
    return `${path} is not valid JSONC (${errorMessage(error)})`;
  }
  const problem = shapeProblem(brake);
  return problem === undefined
    ? { exists, text, brake }
    : `${path}: ${problem}`;
}

async function loadChange(): Promise<Change> {
  const { applyEdits, modify } = await import("jsonc-parser");
  return (
    source: string,
    location: (string | number)[],
    value: unknown,
  ): string =>
    applyEdits(
      source,
      modify(source, location, value, {
        formattingOptions: { insertSpaces: true, tabSize: 2 },
      }),
    );
}

async function applyEdit(
  path: string,
  edit: BrakeSettingsEdit,
): Promise<WriteResult> {
  const loaded = loadConfig(path);
  if (typeof loaded === "string") return { ok: false, message: loaded };
  const { exists, text, brake } = loaded;
  const current = resolveEmergencyBrake(brake).settings;
  if (isNoop(edit, current)) return { ok: true, settings: current };
  const hosts = isRecord(brake) ? brake.trustedHosts : undefined;
  const edited = editedText(
    await loadChange(),
    text,
    edit,
    Array.isArray(hosts) ? (hosts as unknown[]) : undefined,
  );
  const settings = resolveEmergencyBrake(
    parseJsoncStrict(edited).emergencyBrake,
  ).settings;
  replaceFile(path, exists ? edited : `${edited}\n`, !exists);
  return { ok: true, settings };
}
