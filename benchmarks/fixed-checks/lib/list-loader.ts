import { readFile, realpath } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { gitRaw } from "./git.ts";
import { type CommandList, parseList } from "./list.ts";
import {
  insideDirectory,
  lexicalInsideLists,
  PUBLIC_LISTS_REL,
  relativeToRepo,
} from "./public-folder.ts";
import { messageOf } from "./report.ts";

export interface LoadedList {
  relPath: string;
  isPublic: boolean;
  list: CommandList;
}

async function repoRealPath(repoDir: string): Promise<string> {
  try {
    return await realpath(repoDir);
  } catch {
    return resolve(repoDir);
  }
}

async function listsRealPath(repoDir: string): Promise<string | undefined> {
  try {
    return await realpath(join(repoDir, PUBLIC_LISTS_REL));
  } catch {
    return undefined;
  }
}

export async function loadList(
  listPath: string,
  repoDir: string,
): Promise<LoadedList> {
  let realPath: string;
  try {
    realPath = await realpath(listPath);
  } catch (error) {
    throw new Error(`Cannot read list ${listPath}: ${messageOf(error)}`);
  }
  let text: string;
  try {
    text = await readFile(realPath, "utf8");
  } catch (error) {
    throw new Error(`Cannot read list ${listPath}: ${messageOf(error)}`);
  }
  const list = parseList(text, basename(listPath));
  const repoReal = await repoRealPath(repoDir);
  const listsReal = await listsRealPath(repoReal);
  const listedPublic = lexicalInsideLists(listPath, repoDir);
  const realPublic =
    listsReal !== undefined && insideDirectory(listsReal, realPath);
  return {
    relPath: relativeToRepo(repoReal, realPath, listPath),
    isPublic: listedPublic || realPublic,
    list,
  };
}

export interface OlderList {
  list: CommandList;
  missing: boolean;
}

export function showCommittedFile(
  commit: string,
  relPath: string,
  repoDir: string,
): string {
  const shown = gitRaw(repoDir, [
    "show",
    "--end-of-options",
    `${commit}:${relPath}`,
  ]);
  if (shown.code !== 0) throw new Error(shown.stderr.trim());
  return shown.stdout;
}

export async function loadOlderList(
  commit: string,
  loaded: LoadedList,
  repoDir: string,
): Promise<OlderList> {
  const exists = gitRaw(repoDir, [
    "ls-tree",
    "-z",
    "--name-only",
    commit,
    "--",
    loaded.relPath,
  ]);
  if (exists.code !== 0) throw new Error(exists.stderr.trim());
  if (exists.stdout.length === 0) return { list: loaded.list, missing: true };
  const shown = showCommittedFile(commit, loaded.relPath, repoDir);
  return { list: parseList(shown, loaded.list.name), missing: false };
}
