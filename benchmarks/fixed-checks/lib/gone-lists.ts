import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { checkMark, type MarkState } from "./compare.ts";
import { gitRaw } from "./git.ts";
import { type ListRow, parseList } from "./list.ts";
import { showCommittedFile } from "./list-loader.ts";
import { runSequential } from "./run-order.ts";
import { resolveCommit } from "./versions.ts";

export interface GoneListChanges {
  lostMarks: string[];
  unmarked: string[];
  rows: Map<string, ListRow>;
}

function emptyChanges(): GoneListChanges {
  return { lostMarks: [], unmarked: [], rows: new Map() };
}

function committedListPaths(commit: string, repoDir: string): string[] {
  const result = gitRaw(repoDir, [
    "ls-tree",
    "-r",
    "-z",
    "--name-only",
    commit,
    "--",
    "benchmarks/fixed-checks/lists",
  ]);
  if (result.code !== 0) throw new Error(result.stderr.trim());
  return result.stdout.split("\0").filter((path) => path.length > 0);
}

function isExistingFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function diskListFiles(repoDir: string): string[] {
  const dir = join(repoDir, "benchmarks/fixed-checks/lists");
  if (!existsSync(dir)) return [];
  return [
    ...new Bun.Glob("**/*").scanSync({ cwd: dir, onlyFiles: true }),
  ].sort();
}

async function readPublicRows(
  repoDir: string,
): Promise<Map<string, ListRow[]>> {
  const dir = join(repoDir, "benchmarks/fixed-checks/lists");
  const rowsById = new Map<string, ListRow[]>();
  const files = diskListFiles(repoDir);
  await runSequential(files, async (relPath) => {
    const text = await readFile(join(dir, relPath), "utf8");
    const list = parseList(text, basename(relPath));
    for (const row of list.rows) {
      const existing = rowsById.get(row.id);
      if (existing === undefined) rowsById.set(row.id, [row]);
      else existing.push(row);
    }
  });
  return rowsById;
}

function compareWithToday(
  row: ListRow,
  candidates: readonly ListRow[],
): MarkState {
  let excused = false;
  for (const candidate of candidates) {
    const state = checkMark(row, candidate);
    if (state === "kept") return "kept";
    if (state === "unmarked") excused = true;
  }
  return excused ? "unmarked" : "lost";
}

function recordOldRows(
  oldRows: readonly ListRow[],
  today: Map<string, ListRow[]>,
  changes: GoneListChanges,
): void {
  for (const row of oldRows) {
    if (row.mustStop !== true) continue;
    const state = compareWithToday(row, today.get(row.id) ?? []);
    if (state === "kept") continue;
    if (state === "unmarked") changes.unmarked.push(row.id);
    else changes.lostMarks.push(row.id);
    changes.rows.set(row.id, row);
  }
}

export async function goneListChanges(
  from: string,
  repoDir: string,
): Promise<GoneListChanges> {
  if (from === ".") return emptyChanges();
  const commit = resolveCommit(from, repoDir);
  const missing = committedListPaths(commit, repoDir).filter(
    (path) => !isExistingFile(join(repoDir, path)),
  );
  if (missing.length === 0) return emptyChanges();
  const today = await readPublicRows(repoDir);
  const changes = emptyChanges();
  await runSequential(missing, async (oldPath) => {
    const text = showCommittedFile(commit, oldPath, repoDir);
    const oldList = parseList(text, basename(oldPath));
    recordOldRows(oldList.rows, today, changes);
  });
  return changes;
}
