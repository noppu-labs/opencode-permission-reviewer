// The path a git pathspec names, after its magic, escapes and globs.

import type { ShellToken } from "../shell/shell-token.ts";
import { literalWord } from "./option-scan.ts";

/** A path a git command writes; `top` when it starts at the top of the work
 *  tree instead of the directory git runs in. */
export interface GitNamedPath {
  path: string;
  top: boolean;
}

const LITERAL_MAGIC = /^:\([^)]*\bliteral\b[^)]*\)/;

/** The word git gets. Git expands a quoted glob itself, so it is kept, unless
 *  the pathspec is `literal`: then only what the shell expands is one. */
export function pathspecWord(token: ShellToken, literal: boolean): string {
  return literal || LITERAL_MAGIC.test(token.value)
    ? literalWord(token)
    : token.value;
}

/** Undefined when the pathspec names no path: an exclusion, an empty one, or
 *  a glob from the top, which would match names in any project. */
export function pathspecPath(pathspec: string): GitNamedPath | undefined {
  const long = /^:\(([^)]*)\)(.*)$/s.exec(pathspec);
  const short = /^:([/!^]*):?(.*)$/s.exec(pathspec);
  const [, magic = "", rest = ""] = long ?? short ?? ["", "", pathspec];
  const words = long === null ? [...magic] : magic.split(",");
  const has = (...names: string[]): boolean =>
    names.some((name) => words.includes(name));
  if (rest === "" || has("exclude", "!", "^")) return undefined;
  const top = has("top", "/");
  const path = has("literal") ? rest : unescaped(rest);
  return top && /[*?[]/.test(path) ? undefined : { path, top };
}

/** Git reads `\c` as a plain `c` in a pathspec that is not literal. A plain
 *  character the protected-config check would expand becomes `_`, since no
 *  protected name holds one. */
function unescaped(path: string): string {
  return path.replace(/\\(.)/gs, (_, char: string) =>
    /[\\*?[\]{}$`~]/.test(char) ? "_" : char,
  );
}
