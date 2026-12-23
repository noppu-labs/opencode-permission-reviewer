// The path a git pathspec names, after its magic, escapes and globs.

import type { ShellToken } from "../shell/shell-token.ts";
import { literalWord } from "./option-scan.ts";

/** A path a git command writes; `top` when it starts at the top of the work
 *  tree instead of the directory git runs in. */
export interface GitNamedPath {
  path: string;
  top: boolean;
}

/** The word git gets. Git expands a quoted glob itself, so it stays a glob.
 *  In a `literal` pathspec only an unquoted glob does, because the shell
 *  expands it. */
export function pathspecWord(token: ShellToken, literal: boolean): string {
  return literal || splitMagic(token.value).magic.includes("literal")
    ? literalWord(token)
    : token.value;
}

/** Undefined when the pathspec names no path: an exclusion, an empty one, or
 *  a glob from the top, which would match names in any project. */
export function pathspecPath(pathspec: string): GitNamedPath | undefined {
  const { magic, rest } = splitMagic(pathspec);
  const has = (...names: string[]): boolean =>
    names.some((name) => magic.includes(name));
  if (rest === "" || has("exclude", "!", "^")) return undefined;
  const top = has("top", "/");
  const path = has("literal") ? rest : unescaped(rest);
  return top && /[*?[]/.test(path) ? undefined : { path, top };
}

/** The magic of a pathspec, as words (`:(top,glob)x`) or signs (`:/!x`), and
 *  the rest. A comma in an attribute value is written `\,`. */
function splitMagic(pathspec: string): { magic: string[]; rest: string } {
  if (!pathspec.startsWith(":")) return { magic: [], rest: pathspec };
  const close = pathspec.startsWith(":(") ? pathspec.indexOf(")") : -1;
  if (close !== -1)
    return {
      magic: pathspec.slice(2, close).split(/(?<!\\),/),
      rest: pathspec.slice(close + 1),
    };
  const signed = pathspec.slice(1);
  const found = signed.search(/[^/!^]/);
  const end = found === -1 ? signed.length : found;
  return {
    magic: [...signed.slice(0, end)],
    rest: signed.slice(signed[end] === ":" ? end + 1 : end),
  };
}

/** Git reads `\c` as a plain `c` in a pathspec that is not literal. A
 *  character the protected-config check would expand becomes `_` instead,
 *  because no protected file name holds such a character. */
function unescaped(path: string): string {
  return path.replace(/\\(.)/gs, (_, char: string) =>
    /[\\*?[\]{}$`~]/.test(char) ? "_" : char,
  );
}
