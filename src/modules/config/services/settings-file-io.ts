import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PanelKey, PanelSettings } from "../models/panel-keys.ts";
import type { Change } from "./brake-settings-edit.ts";

export const EMPTY_OBJECT = "{}";

export type ReadResult<Settings> =
  | { status: "ok" | "missing"; settings: Settings }
  | { status: "error"; message: string };

export type WriteResult<Settings> =
  { ok: true; settings: Settings } | { ok: false; message: string };

/** Previews of the text and enum values in the file that the settings do not
 *  carry. */
export type InvalidValues = Readonly<Partial<Record<PanelKey, string>>>;

/** What the file holds. `providerIssue` is why a stored `systemOneProvider`
 *  is not in the settings (the loader would ignore it), and `invalid` the text
 *  and enum values it would ignore. */
export type PanelRead =
  | {
      status: "ok" | "missing";
      settings: PanelSettings;
      providerIssue?: string;
      invalid?: InvalidValues;
    }
  | { status: "error"; message: string };

/** The raw stored provider, wrapped so that "absent" is a value too. */
export interface StoredProvider {
  readonly value: unknown;
}

/** `warnings` are the config warnings the edit adds; ones the file already
 *  had are left out. */
export type PanelWriteResult =
  | {
      ok: true;
      settings: PanelSettings;
      warnings: string[];
      /** The file already held the requested value and was not touched. */
      unchanged?: true;
      /** What the user should confirm before this edit is saved. */
      confirmations?: string[];
      /** The `systemOneProvider` value in the file as this result read it (raw,
       *  valid or not); pass it back as `expected` to guard a later write. */
      stored?: StoredProvider;
    }
  | { ok: false; message: string };

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function configText(text: string): string {
  return text.trim() === "" ? EMPTY_OBJECT : text;
}

/** Write `text` to `path` through a fresh exclusive temp file in the same
 *  directory, then rename it over the target. */
export function replaceFile(path: string, text: string, create: boolean): void {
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

export async function loadChange(): Promise<Change> {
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
