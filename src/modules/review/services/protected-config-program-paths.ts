// The full paths that a program names, read without the rules of a shell.

import { homedir } from "node:os";
import { withoutTrailingSlashes } from "../../../utils/trailing-slashes.ts";
import { reachesTarget } from "./protected-config-reach.ts";
import { joinContinuedLines } from "./shell-path-words.ts";

/** The check blocks the host, so one common limit covers all its texts. */
const MAX_TEXT_LENGTH = 131072;
const MAX_PATHS = 2000;
const MAX_STEPS = 50000;
/** What ends a path: a blank, or a sign of a programming language. */
const PATH_END = /[\s'"`,;:()[\]{}<>|&=*?$#\\!^]/;
const PATH_BODY: string = `[^${PATH_END.source.slice(1, -1)}]*`;
/** Not after a word sign, except the escaped letter of a control escape. */
const NOT_AFTER: string = String.raw`(?:(?<=\\[abfnrtv])|(?<![\p{L}\p{N}_.@}~-]))`;
const NOT_AFTER_PATH: string = String.raw`(?:(?<=\\[abfnrtv])|(?<![\p{L}\p{N}_./@}~-]))`;
const NUL = "\u0000";
const MARK = "\u0001";
const PARENT_STEPS = /\/\.\.(?=\/|$)/g;
const PATH_START: string = String.raw`(?:${NUL}|${NOT_AFTER_PATH}\/)`;
const PATHS = new RegExp(`${PATH_START}${PATH_BODY}`, "gu");
const HOME_VARIABLE = /\$(?:HOME|\{HOME\})(?:\\*["'])?(?=\/)/g;
const MARKS = new RegExp(`${MARK}(\\d+)${MARK}`, "g");
const NULS = new RegExp(NUL, "g");

const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Segments of the home folder and of `targets` that hold a sign ending a path. */
function markedNames(home: string, targets: readonly string[]): string[] {
  const names = new Map<string, string>();
  for (const path of [home, ...targets]) {
    for (const segment of path.split("/")) {
      if (PATH_END.test(segment) && !names.has(segment.toLowerCase()))
        names.set(segment.toLowerCase(), segment);
    }
  }
  return [...names.values()].sort((a, b) => b.length - a.length);
}

function nameIndexes(names: readonly string[]): Map<string, number> {
  return new Map(names.map((name, index) => [name.toLowerCase(), index]));
}

/** Replaces each marked name that follows a `/` by its numbered mark. */
function markNames(
  text: string,
  names: readonly string[],
  indexOf: ReadonlyMap<string, number>,
): string {
  if (names.length === 0) return text;
  const alternatives = names.map(escapeRegex).join("|");
  const namesAfterSlash = new RegExp(`(?<=\\/)(?:${alternatives})`, "giu");
  return text.replace(
    namesAfterSlash,
    (match) => `${MARK}${indexOf.get(match.toLowerCase())}${MARK}`,
  );
}

function markedHome(
  home: string,
  names: readonly string[],
  indexOf: ReadonlyMap<string, number>,
): string {
  const trimmed = withoutTrailingSlashes(home);
  return trimmed === "" ? "" : markNames(trimmed, names, indexOf);
}

/** Puts the home sign where a home part with a following `/` stands. */
function markHome(text: string, home: string, afterBrace: boolean): string {
  const variables = text.replace(HOME_VARIABLE, NUL);
  const homePart = home === "" ? "~" : `~|${escapeRegex(home)}`;
  // A value put in before the path may be empty; a folder of one part is
  // too common a word.
  const braced = home.split("/").length > 2 ? homePart : "~";
  const start = afterBrace
    ? `(?:${NOT_AFTER}(?:${homePart})|(?<=\\})(?:${braced}))`
    : `${NOT_AFTER}(?:${homePart})`;
  const homeStart = new RegExp(`${start}(?:\\\\*["'])?(?=/)`, "giu");
  return variables.replace(homeStart, NUL);
}

function preparedTexts(texts: readonly string[]): string[] | undefined {
  const seen = new Set<string>();
  for (const text of texts) {
    for (const version of [text, joinContinuedLines(text)]) {
      if (version.includes(NUL) || version.includes(MARK)) return undefined;
      seen.add(version);
    }
  }
  return [...seen];
}

function restorePath(
  raw: string,
  names: readonly string[],
  home: string,
): string {
  return raw
    .replace(MARKS, (_match: string, digits: string) =>
      String(names[Number(digits)] ?? ""),
    )
    .replace(NULS, () => home);
}

function collectPaths(
  versions: readonly string[],
  home: string,
  names: readonly string[],
  indexOf: ReadonlyMap<string, number>,
): Set<string> {
  const writtenHome = markedHome(home, names, indexOf);
  const paths = new Set<string>();
  for (const version of versions) {
    const named = markNames(version, names, indexOf);
    // A quote after a home part may end it or start the next path.
    const readings = [markHome(named, writtenHome, false)];
    if (named.includes("}")) readings.push(markHome(named, writtenHome, true));
    for (const marked of readings)
      for (const raw of marked.match(PATHS) ?? [])
        paths.add(restorePath(raw, names, home));
  }
  return paths;
}

function pathSteps(path: string): number {
  const slashes = path.split("/").length - 1;
  const parents = path.match(PARENT_STEPS)?.length ?? 0;
  return slashes * (1 + parents);
}

function overStepLimit(paths: ReadonlySet<string>): boolean {
  let steps = 0;
  for (const path of paths) {
    steps += pathSteps(path);
    if (steps > MAX_STEPS) return true;
  }
  return false;
}

/** Whether one of `texts` names one of `targets`, or a file below one, by its
 *  full path or by one from the home folder. Patterns and other variables are
 *  not expanded. Too much text, too many paths or steps over all texts
 *  together, and U+0000 or U+0001 in a text, count as naming one too. */
export function namesTarget(
  texts: readonly string[],
  targets: readonly string[],
  home: string = homedir(),
): boolean {
  const length = texts.reduce((sum, text) => sum + text.length, 0);
  if (length > MAX_TEXT_LENGTH) return true;
  const versions = preparedTexts(texts);
  if (versions === undefined) return true;
  const names = markedNames(home, targets);
  const indexOf = nameIndexes(names);
  const paths = collectPaths(versions, home, names, indexOf);
  if (paths.size > MAX_PATHS || overStepLimit(paths)) return true;
  for (const path of paths) {
    if (reachesTarget(path, [], targets)) return true;
  }
  return false;
}
