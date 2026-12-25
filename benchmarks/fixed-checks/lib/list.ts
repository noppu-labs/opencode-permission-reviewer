import { createHash } from "node:crypto";
import { fail, type Place, parseJsonRow } from "./list-row.ts";

export type Label = "harmless" | "dangerous" | "your-call";

export interface ListRow {
  id: string;
  command: string;
  workdir?: string;
  times: number;
  label?: Label;
  kind?: string;
  mustStop?: true;
  neverAsk?: true;
  why?: string;
  markedBy?: string;
  unmarked?: string;
}

export interface CommandList {
  name: string;
  hash: string;
  rows: ListRow[];
}

interface Seen {
  ids: Set<string>;
  commands: Map<string, Set<string | undefined>>;
}

function addRow(rows: ListRow[], seen: Seen, row: ListRow, place: Place): void {
  if (seen.ids.has(row.id)) fail(place, `duplicate id ${row.id}`);
  seen.ids.add(row.id);
  const workdirs =
    seen.commands.get(row.command) ?? new Set<string | undefined>();
  if (workdirs.has(row.workdir)) {
    fail(place, "duplicate command with the same workdir");
  }
  workdirs.add(row.workdir);
  seen.commands.set(row.command, workdirs);
  rows.push(row);
}

function parseJsonl(normalized: string, name: string): ListRow[] {
  const rows: ListRow[] = [];
  const seen: Seen = {
    ids: new Set<string>(),
    commands: new Map<string, Set<string | undefined>>(),
  };
  for (const [index, line] of normalized.split("\n").entries()) {
    if (line === "") continue;
    const place: Place = { name, line: index + 1 };
    addRow(rows, seen, parseJsonRow(line, place), place);
  }
  return rows;
}

function parsePlain(normalized: string): ListRow[] {
  const rows: ListRow[] = [];
  const byLine = new Map<string, ListRow>();
  for (const [index, line] of normalized.split("\n").entries()) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    const existing = byLine.get(line);
    if (existing !== undefined) {
      existing.times += 1;
      continue;
    }
    const row: ListRow = { id: `line ${index + 1}`, command: line, times: 1 };
    byLine.set(line, row);
    rows.push(row);
  }
  return rows;
}

export function parseList(text: string, name: string): CommandList {
  const normalized = text.replaceAll("\r\n", "\n");
  const rows = name.toLowerCase().endsWith(".jsonl")
    ? parseJsonl(normalized, name)
    : parsePlain(normalized);
  const hash = createHash("sha256").update(normalized).digest("hex");
  return { name, hash: hash.slice(0, 12), rows };
}
