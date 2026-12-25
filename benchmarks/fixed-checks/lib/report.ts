import { appendFile } from "node:fs/promises";
import type { Comparison, ListChanges } from "./compare.ts";
import type { ListRow } from "./list.ts";
import { printable } from "./printable.ts";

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
  if (row === undefined) return printable(id);
  const kind = row.kind === undefined ? "" : ` (${printable(row.kind)})`;
  const command = show ? ` ${printable(JSON.stringify(row.command))}` : "";
  return `${printable(id)}${kind}${command}`;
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
    ...problems.map((problem) => `  ${printable(problem)}`),
  ];
}

function noAnnotationStart(text: string): string {
  return text
    .split(/([\n\r\u2028\u2029])/)
    .map((line) =>
      line.trimStart().startsWith("::") ? line.replace(":", "\\u003a") : line,
    )
    .join("");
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
    const safe = noAnnotationStart(text);
    if (this.#print === undefined) console.log(safe);
    else this.#print(safe);
    this.#pieces.push(safe);
  }

  error(text: string): void {
    const escaped = noAnnotationStart(printable(text));
    if (this.#print === undefined) console.error(escaped);
    else this.#print(escaped);
    this.#pieces.push(escaped);
  }

  async flush(): Promise<void> {
    if (this.#summary === undefined || this.#pieces.length === 0) return;
    const text = this.#pieces.join("\n");
    let longest = 0;
    for (const match of text.matchAll(/`+/g)) {
      longest = Math.max(longest, match[0].length);
    }
    const fence = "`".repeat(Math.max(3, longest + 1));
    const body = `${fence}\n${text}\n${fence}\n`;
    await appendFile(this.#summary, body, "utf8");
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
