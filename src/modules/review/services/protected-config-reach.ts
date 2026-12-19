import { readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";
import { fold, segmentsReach } from "./shell-pattern-segments.ts";

const PARENT_STEP = /\/\.\.(?=\/|$)/;
const MAX_LINKS = 8;
const MAX_PHYSICAL_LENGTH = 4096;

/** Whether a shell word, which may hold glob characters, brace groups, `$`
 *  variables or substitutions, can name `directory` or something below it.
 *  Both arguments are absolute. */
export function patternReaches(path: string, directory: string): boolean {
  return segmentsReach(path, directory);
}

function physicalDirectory(path: string): string {
  try {
    return realpathSync(dirname(path));
  } catch {
    return dirname(path);
  }
}

function followExisting(path: string): string {
  let current = path;
  const tail: string[] = [];
  let links = 0;
  for (;;) {
    try {
      return join(realpathSync(current), ...tail);
    } catch {
      // not resolvable as a whole; fall through to link or parent handling
    }
    let link: string | undefined;
    try {
      link = readlinkSync(current);
    } catch {
      link = undefined;
    }
    if (link !== undefined) {
      links++;
      if (links > MAX_LINKS) return join(current, ...tail);
      current = resolve(physicalDirectory(current), link);
      continue;
    }
    const parent = dirname(current);
    if (parent === current) return join(current, ...tail);
    tail.unshift(basename(current));
    current = parent;
  }
}

/** The path with every symlink of its existing part followed, including
 *  those before a `..` step (the step then goes up from the link's target).
 *  A dangling link is followed too, since writing through it creates its
 *  target. Never throws. */
export function physicalPath(path: string): string {
  try {
    if (!isAbsolute(path)) return path;
    const step = PARENT_STEP.exec(path);
    if (step) {
      const parent = dirname(physicalPath(path.slice(0, step.index) || "/"));
      const rest = path.slice(step.index + step[0].length);
      return physicalPath(`${parent === "/" ? "" : parent}${rest}` || "/");
    }
    return followExisting(path);
  } catch {
    return path;
  }
}

/** Case-folded containment of `path` in `directory`, the directory itself
 *  included. */
export function within(path: string, directory: string): boolean {
  const rel = relative(fold(directory), fold(path));
  return rel === "" || !(isAbsolute(rel) || /^\.\.(\/|$)/.test(rel));
}

function configHome(): string {
  const value = process.env.XDG_CONFIG_HOME;
  return value && isAbsolute(value) ? value : join(homedir(), ".config");
}

/** Expands a leading `~`, `$HOME`, `${HOME}`, `$XDG_CONFIG_HOME`,
 *  `${XDG_CONFIG_HOME}` or `file:` URL. */
export function expandStart(value: string): string {
  if (value.startsWith("file:")) {
    try {
      return fileURLToPath(value);
    } catch {
      return value;
    }
  }
  return value
    .replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => homedir())
    .replace(
      /^(\$XDG_CONFIG_HOME|\$\{XDG_CONFIG_HOME\})(?=\/|$)/,
      configHome(),
    );
}

const WORD_SPLIT = /[\s;|&<>=()]/;
const WORD_END = /[\s;|&<>=]/;

/** Index of the last character of the `$(` substitution that opens at `open`.
 *  Without a closing `)` it runs to the end of the word. */
function substitutionEnd(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "$" && text[i + 1] === "(") {
      depth++;
      i++;
    } else if (text[i] === ")" && --depth === 0) return i;
  }
  let end = open + 1;
  while (end + 1 < text.length && !WORD_END.test(text[end + 1] as string)) {
    end++;
  }
  return end;
}

/** Path-like words of a command or argument: those with a `/`, or starting
 *  with `~` or `$`. A `$(...)` substitution stays inside its word. */
export function pathWords(text: string): string[] {
  const clean = text.replace(/['"\\]/g, "");
  const words: string[] = [];
  let word = "";
  const flush = (): void => {
    if (word.includes("/") || /^[~$]/.test(word)) words.push(word);
    word = "";
  };
  for (let i = 0; i < clean.length; i++) {
    const char = clean[i] as string;
    if (char === "$" && clean[i + 1] === "(") {
      const end = substitutionEnd(clean, i);
      word += clean.slice(i, end + 1);
      i = end;
    } else if (WORD_SPLIT.test(char)) flush();
    else word += char;
  }
  flush();
  return words;
}

/** Whether a command word names, or by pattern, link or `..` step could
 *  reach, any of `targets`. Relative words are tried against each base. */
export function reachesTarget(
  word: string,
  bases: readonly string[],
  targets: readonly string[],
): boolean {
  const expanded = expandStart(word);
  const stated = isAbsolute(expanded)
    ? [expanded]
    : bases.map((base) => `${base.replace(/\/+$/, "")}/${expanded}`);
  for (const path of stated) {
    const candidates = [resolve(path)];
    if (path.length <= MAX_PHYSICAL_LENGTH) {
      candidates.push(physicalPath(resolve(path)));
      if (PARENT_STEP.test(path)) candidates.push(physicalPath(path));
    }
    const hit = candidates.some((candidate) =>
      targets.some(
        (target) =>
          within(candidate, target) || patternReaches(candidate, target),
      ),
    );
    if (hit) return true;
  }
  return false;
}
