// The files that a text anywhere in OpenCode's config names, such as the program of an `mcp` server.

import { statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { namedIn } from "./protected-config-names.ts";
import { expandHome } from "./protected-config-targets.ts";
import { within } from "./shell-pattern-segments.ts";

/** A full path as a config may write it. */
export const FULL_PATH = /^(?:\/|~\/|file:\/\/)/;
/** What stands between the paths of a text. The `:` is that of a list or a
 *  mount, not that of an address. */
const BETWEEN = /[\s=,;|&"'`()<>]+|:(?=\/(?!\/)|~\/|\.{1,2}\/)/;
const ADDRESS = /^(?!file:)[a-z][a-z+.-]*:\/\//i;
const VARIABLE = /\{env:([^}]*)\}/g;
const PATTERN_SEGMENT = /[*?[{]/;

/** The full path an entry of a config in `directory` names. Of a pattern, the
 *  directory before its first wildcard. */
export function pathOf(entry: string, directory: string): string {
  const path = entry.startsWith("file://") ? fileURLToPath(entry) : entry;
  const isFull = isAbsolute(path) || path.startsWith("~/");
  const segments = expandHome(isFull ? path : join(directory, path)).split("/");
  const wild = segments.findIndex((part) => PATTERN_SEGMENT.test(part));
  return (wild === -1 ? segments : segments.slice(0, wild)).join("/") || "/";
}

/** No file has a longer name, and none is looked up by a longer path. */
const TOO_LONG = /[^/]{256}/;
const MAX_PATH = 1024;
/** Different files the texts may name. */
const MAX_FILES = 300;

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The files that a relative piece may name. A directory does not count: it is
 *  often the project itself, and then every file would. */
function filesFrom(piece: string, folders: readonly string[]): string[] {
  if (PATTERN_SEGMENT.test(piece)) return [];
  return folders
    .map((folder) => [folder, join(folder, piece)] as const)
    .filter(([folder, path]) => !within(folder, path) && !isDirectory(path))
    .map(([, path]) => path);
}

function placesOf(piece: string, folders: readonly string[]): string[] {
  const isNamed = namedIn(piece) !== undefined;
  if (FULL_PATH.test(piece)) {
    const path = pathOf(piece, "/");
    return isNamed || !isDirectory(path) ? [path] : [];
  }
  if (isNamed) throw new Error(`"${piece}" does not show its folder`);
  return /[/.]/.test(piece) ? filesFrom(piece, folders) : [];
}

/** The value of a variable that is the whole piece. One in a path keeps the
 *  config from showing which file that is, so this throws. */
function filledIn(piece: string): string {
  const rest = piece.replace(VARIABLE, "");
  if (rest !== piece && /[/.]/.test(rest))
    throw new Error("a variable is part of a path");
  return piece.replace(VARIABLE, (_, name: string) => process.env[name] ?? "");
}

const mayBePath = (piece: string): boolean =>
  piece !== "" &&
  piece.length <= MAX_PATH &&
  !ADDRESS.test(piece) &&
  !TOO_LONG.test(piece);

/** The files that `texts` name. A relative path is taken from each of
 *  `folders`. Throws when a text names a protected name without its folder or
 *  a path with a variable in it, and when there are too many files. */
export function mentionedFiles(
  texts: readonly string[],
  folders: readonly string[],
): string[] {
  const pieces = new Set(texts.flatMap((text) => text.split(BETWEEN)));
  const files = new Set<string>();
  for (const piece of pieces) {
    if (!mayBePath(piece)) continue;
    const filled = filledIn(piece);
    if (!mayBePath(filled)) continue;
    for (const file of placesOf(filled, folders)) files.add(file);
    if (files.size > MAX_FILES) throw new Error("too many files are named");
  }
  return [...files];
}
