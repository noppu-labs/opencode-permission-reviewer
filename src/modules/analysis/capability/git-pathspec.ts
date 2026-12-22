// The path a git pathspec names, after its magic, escapes and globs.

/** A path a git command writes; `top` when it starts at the top of the work
 *  tree instead of the directory git runs in. */
export interface GitNamedPath {
  path: string;
  top: boolean;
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
  if (has("literal")) return { path: literalPath(rest), top };
  const path = unescaped(rest);
  return top && /[*?[]/.test(path) ? undefined : { path, top };
}

/** What the protected-config check reads as more than itself. No protected
 *  name holds one, so a literal one becomes `_`. */
const SPECIAL = /[\\*?[\]{}$`~]/g;

export function literalPath(path: string): string {
  return path.replace(SPECIAL, "_");
}

/** Git reads `\c` as a plain `c` in a pathspec that is not literal. */
function unescaped(path: string): string {
  return path.replace(/\\(.)/gs, (_, char: string) => literalPath(char));
}
