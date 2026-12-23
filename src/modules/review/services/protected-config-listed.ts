// The local files that OpenCode's global config lists as plugins or instructions, which a reviewer session loads too.

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { asObjectLike } from "../../../utils/is-record.ts";
import { parseJsoncStrict } from "../../config/services/jsonc.ts";
import { expandHome } from "./protected-config-targets.ts";

const CONFIG_FILE = /^(?:opencode\.jsonc?|config\.json)$/;
const CONFIG_NAMES = ["opencode.json", "opencode.jsonc", "config.json"];
const PLUGIN_KEYS = ["plugin", "plugins"];
/** OpenCode puts another text in place of these when it reads the config. */
const FILLED_IN = /\{(?:env|file):/;
const PATTERN_SEGMENT = /[*?[{]/;

/** Every text in `value`, at any depth. */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textsIn);
  return Object.values(asObjectLike(value) ?? {}).flatMap(textsIn);
}

/** The full path an entry names. A package name gives a path in the config
 *  directory, which is protected anyway. Of a pattern, the directory before
 *  its first wildcard. */
function pathOf(entry: string, directory: string): string {
  const path = entry.startsWith("file://") ? fileURLToPath(entry) : entry;
  const isFull = isAbsolute(path) || path.startsWith("~/");
  const segments = expandHome(isFull ? path : join(directory, path)).split("/");
  const wild = segments.findIndex((part) => PATTERN_SEGMENT.test(part));
  return (wild === -1 ? segments : segments.slice(0, wild)).join("/") || "/";
}

/** The directory of the package a plugin's path is in, as a plugin loads its
 *  other files too. A package file in the home directory or above it does not
 *  count. */
function packageOf(path: string): string {
  const isDirectory = statSync(path, { throwIfNoEntry: false })?.isDirectory();
  const start = isDirectory === true ? path : dirname(path);
  const isAboveHome = (directory: string): boolean =>
    !relative(directory, homedir()).startsWith("..");
  for (let at = start; !isAboveHome(at); at = dirname(at))
    if (existsSync(join(at, "package.json"))) return at;
  return start;
}

function placesIn(text: string, directory: string): string[] {
  const config = parseJsoncStrict(text);
  const plugins = textsIn(PLUGIN_KEYS.map((key) => config[key]));
  const instructions = textsIn(config.instructions);
  if ([...plugins, ...instructions].some((entry) => FILLED_IN.test(entry)))
    throw new Error("an entry is filled in when OpenCode reads it");
  return [
    ...plugins.map((entry) => packageOf(pathOf(entry, directory))),
    ...instructions.map((entry) => pathOf(entry, directory)),
  ];
}

function readIfPresent(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** What the config files among `places`, or in a directory among them, list.
 *  Undefined when one of them cannot be read. */
export function listedPlaces(places: readonly string[]): string[] | undefined {
  const files = places.flatMap((path) =>
    CONFIG_FILE.test(basename(path))
      ? [path]
      : CONFIG_NAMES.map((name) => join(path, name)),
  );
  try {
    return [...new Set(files)].flatMap((file) => {
      const text = readIfPresent(file);
      return text === undefined ? [] : placesIn(text, dirname(file));
    });
  } catch {
    return undefined;
  }
}
