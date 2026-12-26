import type { CompareOptions } from "./args.ts";
import {
  type LoadedList,
  loadList,
  loadOlderList,
  type OlderList,
} from "./list-loader.ts";
import { messageOf } from "./report.ts";
import {
  resolveCommit,
  unpackVersion,
  type VersionSource,
} from "./versions.ts";

export interface Versions {
  from: VersionSource;
  to: VersionSource;
}

export type LoadedForCompare =
  | { ok: true; loaded: LoadedList; older: OlderList }
  | { ok: false; message: string };

async function olderList(
  loaded: LoadedList,
  options: CompareOptions,
  repoDir: string,
): Promise<OlderList> {
  if (!loaded.isPublic || options.from === ".") {
    return { list: loaded.list, missing: false };
  }
  const commit = resolveCommit(options.from, repoDir);
  return loadOlderList(commit, loaded, repoDir);
}

export async function loadForCompare(
  listPath: string,
  options: CompareOptions,
  repoDir: string,
): Promise<LoadedForCompare> {
  let loaded: LoadedList;
  try {
    loaded = await loadList(listPath, repoDir);
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
  try {
    const older = await olderList(loaded, options, repoDir);
    return { ok: true, loaded, older };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}

export async function resolveVersions(
  options: CompareOptions,
  repoDir: string,
): Promise<Versions | string> {
  try {
    const from = await unpackVersion(options.from, repoDir);
    const to = await unpackVersion(options.to, repoDir);
    return { from, to };
  } catch (error) {
    return messageOf(error);
  }
}
