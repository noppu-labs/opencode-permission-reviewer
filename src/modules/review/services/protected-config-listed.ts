// The local files that OpenCode's global config names, such as plugins and instructions, which a reviewer session loads too.

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { hasErrorCode } from "../../../utils/errno.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import { parseJsoncStrict } from "../../config/services/jsonc.ts";
import { expandHome } from "./protected-config-targets.ts";

const CONFIG_FILE = /^(?:opencode\.jsonc?|config\.json)$/;
const CONFIG_NAMES = ["opencode.json", "opencode.jsonc", "config.json"];
const FULL_PATH = /^(?:\/|~\/|file:\/\/)/;
const WRITTEN_PATH = /^(?:\.{0,2}\/|~\/|file:\/\/)/;
/** OpenCode puts another text in place of these when it reads the config. */
const FROM_VARIABLE = "{env:";
const FROM_FILE = "{file:";
/** A package that npm takes from a path: `a@file:…`, `file:…`, `a@../b`. */
const LOCAL_PACKAGE =
  /(?:^|@)(?:git\+)?(?:file|link|portal|workspace):|@[~.]{0,2}\//;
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

/** Whether the text alone does not show which file a plugin entry names. */
const isUnclearPlugin = (entry: string): boolean =>
  entry.includes(FROM_VARIABLE) ||
  (!WRITTEN_PATH.test(entry) && LOCAL_PACKAGE.test(entry));

/** The same for an instruction. OpenCode looks for a relative one from the
 *  directory of each session upward. */
const isUnclearInstruction = (entry: string): boolean =>
  entry.includes(FROM_VARIABLE) || !FULL_PATH.test(entry);

/** The places that the config `text`, a file in `directory`, names. Throws
 *  when they cannot be told. */
function placesIn(text: string, directory: string): string[] {
  const { plugin, plugins, instructions, ...others } = parseJsoncStrict(text);
  const packages = textsIn([plugin, plugins]);
  const rules = textsIn(instructions).filter(
    (entry) => !/^https?:/.test(entry),
  );
  const rest = textsIn(others);
  const isFilledIn = [text, ...packages, ...rules, ...rest].some((entry) =>
    entry.includes(FROM_FILE),
  );
  if (
    isFilledIn ||
    packages.some(isUnclearPlugin) ||
    rules.some(isUnclearInstruction)
  )
    throw new Error("the config does not show which files it names");
  return [
    ...packages.map((entry) => packageOf(pathOf(entry, directory))),
    ...[...rules, ...rest.filter((entry) => WRITTEN_PATH.test(entry))].map(
      (entry) => pathOf(entry, directory),
    ),
  ];
}

function readIfPresent(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (hasErrorCode(error, "ENOENT") || hasErrorCode(error, "ENOTDIR"))
      return undefined;
    throw error;
  }
}

/** What the config files among `places`, or in a directory among them, name,
 *  and what the config that a variable holds names, as if it were a file in
 *  `session`. Undefined when one of them cannot be read or does not show it. */
export function listedPlaces(
  places: readonly string[],
  session = "/",
): string[] | undefined {
  const files = places.flatMap((path) =>
    CONFIG_FILE.test(basename(path))
      ? [path]
      : CONFIG_NAMES.map((name) => join(path, name)),
  );
  const held = process.env.OPENCODE_CONFIG_CONTENT ?? "";
  try {
    const listed = [...new Set(files)].flatMap((file) => {
      const text = readIfPresent(file);
      return text === undefined ? [] : placesIn(text, dirname(file));
    });
    return held === "" ? listed : [...listed, ...placesIn(held, session)];
  } catch {
    return undefined;
  }
}
