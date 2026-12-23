// The local files that OpenCode's global config names, such as plugins and instructions, which a reviewer session loads too.

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { hasErrorCode } from "../../../utils/errno.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
import { parseJsoncStrict } from "../../config/services/jsonc.ts";
import {
  FULL_PATH,
  mentionedFiles,
  pathOf,
} from "./protected-config-mentions.ts";

const CONFIG_FILE = /^(?:opencode\.jsonc?|config\.json)$/;
const CONFIG_NAMES = ["opencode.json", "opencode.jsonc", "config.json"];
const WRITTEN_PATH = /^(?:\.{0,2}\/|~\/|file:\/\/)/;
/** OpenCode puts another text in place of these when it reads the config. */
const FROM_VARIABLE = "{env:";
const FROM_FILE = "{file:";
/** A package that npm takes from a path: `a@file:…`, `file:…`, `a@../b`. */
const LOCAL_PACKAGE =
  /(?:^|@)(?:git\+)?(?:file|link|portal|workspace):|@[~.]{0,2}\//;

/** Every text in `value`, at any depth. */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textsIn);
  return Object.values(asObjectLike(value) ?? {}).flatMap(textsIn);
}

const isDirectory = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** The directory of the package a plugin's path is in, as a plugin loads its
 *  other files too. A package file in the home directory or above it does not
 *  count. */
function packageOf(path: string): string {
  const start = isDirectory(path) ? path : dirname(path);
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

/** What plugin entries give their plugins: `["name", options]` in V1 and
 *  `{ "package": "name", "options": … }` in V2. */
function optionsOf(entries: unknown): unknown[] {
  if (!Array.isArray(entries)) return [];
  return entries.map((entry) =>
    Array.isArray(entry) ? entry.slice(1) : asObjectLike(entry)?.options,
  );
}

/** The places that the config `text`, a file in `directory`, names. Throws
 *  when they cannot be told. A program that it starts finds a relative path
 *  from the folder of a session. */
function placesIn(
  text: string,
  directory: string,
  sessions: readonly string[],
): string[] {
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
    ...mentionedFiles(
      [...rest, ...textsIn([plugin, plugins].map(optionsOf))],
      [directory, ...sessions],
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

/** The config files that `place` stands for: itself when it is one, else those
 *  OpenCode looks for in it. */
const configsAt = (place: string): string[] =>
  CONFIG_FILE.test(basename(place))
    ? [place]
    : CONFIG_NAMES.map((name) => join(place, name));

export interface ConfigSources {
  /** Config files, and directories that may hold one. */
  places: readonly string[];
  /** What `OPENCODE_CONFIG` names, whatever it is called. */
  stated?: string | undefined;
  /** The folders of the session. */
  sessions: readonly string[];
}

/** What these config files name, and what the config that a variable holds
 *  names, as if it were a file in the session's folder. Undefined when one of
 *  them cannot be read or does not show it. */
export function listedPlaces({
  places,
  stated,
  sessions,
}: ConfigSources): string[] | undefined {
  const files = new Set(places.flatMap(configsAt));
  const held = process.env.OPENCODE_CONFIG_CONTENT ?? "";
  try {
    if (stated !== undefined)
      for (const file of isDirectory(stated) ? configsAt(stated) : [stated])
        files.add(file);
    const listed = [...files].flatMap((file) => {
      const text = readIfPresent(file);
      if (text === undefined) return [];
      return placesIn(text, dirname(file), sessions);
    });
    if (held === "") return listed;
    return [...listed, ...placesIn(held, sessions[0] ?? "/", sessions)];
  } catch {
    return undefined;
  }
}
