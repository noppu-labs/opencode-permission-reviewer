import { basename } from "node:path";
import { checkMark, type ListChanges, type MarkState } from "./compare.ts";
import { gitRaw } from "./git.ts";
import { type ListRow, parseList } from "./list.ts";
import { showCommittedFile } from "./list-loader.ts";
import { PUBLIC_LISTS_REL, readPublicRows } from "./public-folder.ts";
import { runSequential } from "./run-order.ts";
import { resolveCommit } from "./versions.ts";

export type MarkChanges = Pick<ListChanges, "lostMarks" | "unmarked"> & {
  rows: Map<string, ListRow>;
};

function emptyChanges(): MarkChanges {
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
    PUBLIC_LISTS_REL,
  ]);
  if (result.code !== 0) throw new Error(result.stderr.trim());
  return result.stdout.split("\0").filter((path) => path.length > 0);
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
  changes: MarkChanges,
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

export async function checkMarks(
  from: string,
  repoDir: string,
): Promise<MarkChanges> {
  if (from === ".") return emptyChanges();
  const commit = resolveCommit(from, repoDir);
  const oldPaths = committedListPaths(commit, repoDir);
  if (oldPaths.length === 0) return emptyChanges();
  const today = await readPublicRows(repoDir);
  const changes = emptyChanges();
  await runSequential(oldPaths, async (oldPath) => {
    const text = showCommittedFile(commit, oldPath, repoDir);
    const oldList = parseList(text, basename(oldPath));
    recordOldRows(oldList.rows, today, changes);
  });
  return changes;
}
