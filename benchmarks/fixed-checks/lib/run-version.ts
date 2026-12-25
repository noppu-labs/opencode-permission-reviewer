import {
  type CheckedCommand,
  checkCommand,
  type SettingsName,
} from "./core.ts";
import { openVersion, PRETEND_HOME } from "./open-version.ts";
import type { CommandInput } from "./versions.ts";

export interface ChildAnswer {
  results: CheckedCommand[];
  errors: { id: string; message: string }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseRows(value: unknown): CommandInput[] {
  if (!Array.isArray(value)) throw new Error("rows must be an array");
  return value.map((item): CommandInput => {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.command !== "string" ||
      (item.workdir !== undefined && typeof item.workdir !== "string")
    ) {
      throw new Error("each row needs string id and command");
    }
    return {
      id: item.id,
      command: item.command,
      ...(item.workdir === undefined ? {} : { workdir: item.workdir }),
    };
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withoutCommand(message: string, command: string): string {
  return command === "" ? message : message.split(command).join("<command>");
}

export async function answerRows(
  root: string,
  settings: SettingsName,
  rows: readonly CommandInput[],
): Promise<ChildAnswer> {
  const version = await openVersion(root);
  version.loader.setGlobalConfigPathForTests(
    `${PRETEND_HOME}/.config/opencode/permission-reviewer.jsonc`,
  );
  const results: CheckedCommand[] = [];
  const errors: { id: string; message: string }[] = [];
  const runFrom = async (index: number): Promise<void> => {
    const row = rows[index];
    if (row === undefined) return;
    try {
      results.push(
        await checkCommand(version, settings, {
          command: row.command,
          ...(row.workdir === undefined ? {} : { workdir: row.workdir }),
        }),
      );
    } catch (error) {
      errors.push({
        id: row.id,
        message: withoutCommand(errorMessage(error), row.command),
      });
    }
    await runFrom(index + 1);
  };
  await runFrom(0);
  return { results, errors };
}

if (import.meta.main) {
  const [root, settings] = process.argv.slice(2);
  if (
    root === undefined ||
    (settings !== "defaults" && settings !== "brake-asks")
  ) {
    console.error("usage: run-version.ts <root> <defaults|brake-asks>");
    process.exitCode = 2;
  } else {
    const input: unknown = JSON.parse(await Bun.stdin.text());
    const rows = parseRows(input);
    const answer = await answerRows(root, settings, rows);
    process.stdout.write(JSON.stringify(answer));
    process.exitCode = answer.errors.length > 0 ? 3 : 0;
  }
}
