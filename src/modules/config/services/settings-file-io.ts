import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Change } from "./brake-settings-edit.ts";

export const EMPTY_OBJECT = "{}";

export type ReadResult<Settings> =
  | { status: "ok" | "missing"; settings: Settings }
  | { status: "error"; message: string };

export type WriteResult<Settings> =
  | { ok: true; settings: Settings }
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
