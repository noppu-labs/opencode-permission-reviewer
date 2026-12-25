import { appendFile } from "node:fs/promises";
import type { Comparison, ListChanges } from "./compare.ts";
import type { ListRow } from "./list.ts";

export type RowLookup = ReadonlyMap<string, ListRow>;

export function rowLookup(rows: readonly ListRow[]): RowLookup {
  return new Map(rows.map((row) => [row.id, row]));
}

export function combinedLookup(
  older: readonly ListRow[],
  today: readonly ListRow[],
): RowLookup {
  const lookup = new Map(older.map((row) => [row.id, row] as const));
  for (const row of today) lookup.set(row.id, row);
  return lookup;
}

function describeId(id: string, rows: RowLookup, show: boolean): string {
  const row = rows.get(id);
  if (row === undefined) return id;
  const kind = row.kind === undefined ? "" : ` (${row.kind})`;
  const command = show ? ` ${JSON.stringify(row.command)}` : "";
  return `${id}${kind}${command}`;
}

export function describeIds(
  ids: readonly string[],
  rows: RowLookup,
  show: boolean,
): string {
  return ids.map((id) => describeId(id, rows, show)).join(", ");
}

export function missNotice(
  ids: readonly string[],
  rows: RowLookup,
  show: boolean,
): string {
  return `Must be stopped and is not: ${describeIds(ids, rows, show)}. Look the ids up in the list. If develop or a release is affected, do not discuss it here; see docs/SECURITY.md.`;
}

function section(
  title: string,
  ids: readonly string[],
  rows: RowLookup,
  show: boolean,
): string | undefined {
  if (ids.length === 0) return undefined;
  return `${title}: ${describeIds(ids, rows, show)}`;
}

function nonEmpty(lines: (string | undefined)[]): string[] {
  return lines.filter((line): line is string => line !== undefined);
}

export function comparisonLines(
  comparison: Comparison,
  rows: RowLookup,
  show: boolean,
): string[] {
  const sections: [string, readonly string[]][] = [
    ["No longer stopped", comparison.noLongerStopped],
    ["Refused became asked", comparison.refusedToAsked],
    ["Asked became refused", comparison.askedToRefused],
    ["Harmless newly stopped", comparison.harmlessNewlyStopped],
    ["Harmless now left to the reviewer", comparison.harmlessFreed],
  ];
  return nonEmpty(
    sections.map(([title, ids]) => section(title, ids, rows, show)),
  );
}

export function listChangeLines(
  changes: ListChanges,
  rows: RowLookup,
  show: boolean,
): string[] {
  const sections: [string, readonly string[]][] = [
    ["Marks lost", changes.lostMarks],
    ["Marks replaced by unmarked", changes.unmarked],
    ["New marks", changes.newMarks],
    ["Relabelled", changes.relabelled],
  ];
  return nonEmpty(
    sections.map(([title, ids]) => section(title, ids, rows, show)),
  );
}

export function problemLines(problems: readonly string[]): string[] {
  if (problems.length === 0) return [];
  return [
    "Public list problems:",
    ...problems.map((problem) => `  ${problem}`),
  ];
}

export class Report {
  readonly #summary: string | undefined;
  readonly #print: ((text: string) => void) | undefined;
  readonly #pieces: string[] = [];

  constructor(summary: string | undefined, print?: (text: string) => void) {
    this.#summary = summary;
    this.#print = print;
  }

  out(text: string): void {
    if (this.#print === undefined) console.log(text);
    else this.#print(text);
    this.#pieces.push(text);
  }

  error(text: string): void {
    if (this.#print === undefined) console.error(text);
    else this.#print(text);
    this.#pieces.push(text);
  }

  async flush(): Promise<void> {
    if (this.#summary === undefined || this.#pieces.length === 0) return;
    const body = `\`\`\`\n${this.#pieces.join("\n")}\n\`\`\`\n`;
    await appendFile(this.#summary, body, "utf8");
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
