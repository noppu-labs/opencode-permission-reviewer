import type { Stats } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { type CommandList, type ListRow, parseList } from "./list.ts";
import { runSequential } from "./run-order.ts";

export const PUBLIC_LISTS_REL = "benchmarks/fixed-checks/lists";

export interface PublicListFile {
  name: string;
  path: string;
  relPath: string;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function relativeInside(rel: string): boolean {
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  );
}

export function insideDirectory(dir: string, target: string): boolean {
  return relativeInside(relative(dir, target));
}

async function walkPublicPath(
  repoDir: string,
  parts: readonly string[],
  index: number,
  current: string,
): Promise<{ dir: string; missing: boolean }> {
  const part = parts[index];
  if (part === undefined) return { dir: current, missing: false };
  const next = join(current, part);
  let stats: Stats;
  try {
    stats = await lstat(next);
  } catch (error) {
    if (isNotFound(error)) {
      return { dir: join(repoDir, PUBLIC_LISTS_REL), missing: true };
    }
    throw error;
  }
  const prefix = parts.slice(0, index + 1).join("/");
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(`${prefix} is not a real folder`);
  }
  return walkPublicPath(repoDir, parts, index + 1, next);
}

async function inspectPublicFolder(
  repoDir: string,
): Promise<{ dir: string; names: string[]; exists: boolean }> {
  const walked = await walkPublicPath(
    repoDir,
    PUBLIC_LISTS_REL.split("/"),
    0,
    repoDir,
  );
  if (walked.missing) return { dir: walked.dir, names: [], exists: false };
  const dir = walked.dir;
  const entries = (await readdir(dir))
    .sort()
    .filter((name) => name !== ".DS_Store");
  const names = await Promise.all(
    entries.map(async (name): Promise<string> => {
      const entry = await lstat(join(dir, name));
      if (
        entry.isSymbolicLink() ||
        !entry.isFile() ||
        !name.endsWith(".jsonl")
      ) {
        throw new Error(
          `${PUBLIC_LISTS_REL}/${name} is not a regular .jsonl file`,
        );
      }
      return name;
    }),
  );
  return { dir, names, exists: true };
}

export async function publicListFiles(
  repoDir: string,
): Promise<PublicListFile[]> {
  const folder = await inspectPublicFolder(repoDir);
  return folder.names.map((name) => ({
    name,
    path: join(folder.dir, name),
    relPath: `${PUBLIC_LISTS_REL}/${name}`,
  }));
}

async function readPublicLists(
  repoDir: string,
): Promise<{ file: PublicListFile; list: CommandList }[]> {
  const files = await publicListFiles(repoDir);
  const lists: { file: PublicListFile; list: CommandList }[] = [];
  await runSequential(files, async (file) => {
    const text = await readFile(file.path, "utf8");
    lists.push({ file, list: parseList(text, file.name) });
  });
  return lists;
}

export function lexicalInsideLists(listPath: string, repoDir: string): boolean {
  const listsDir = resolve(repoDir, PUBLIC_LISTS_REL);
  return insideDirectory(listsDir, resolve(listPath));
}

export function relativeToRepo(
  repoReal: string,
  realPath: string,
  listPath: string,
): string {
  const fromReal = relative(repoReal, realPath);
  if (relativeInside(fromReal)) {
    return fromReal.split(sep).join("/");
  }
  return relative(repoReal, resolve(listPath)).split(sep).join("/");
}

export async function readPublicRows(
  repoDir: string,
): Promise<Map<string, ListRow[]>> {
  const lists = await readPublicLists(repoDir);
  const rowsById = new Map<string, ListRow[]>();
  for (const { list } of lists) {
    for (const row of list.rows) {
      const existing = rowsById.get(row.id);
      if (existing === undefined) rowsById.set(row.id, [row]);
      else existing.push(row);
    }
  }
  return rowsById;
}
