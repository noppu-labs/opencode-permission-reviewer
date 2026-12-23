// Joins the directories that `git -C` and `patch -d` change to, and puts the result before a path.

/** `path` as named from `directory`. A `..` step stays as written, because it goes up from where a link leads. */
export function under(directory: string, path: string): string {
  return directory === "" || /^[/~]/.test(path) ? path : `${directory}/${path}`;
}

/** The directories as one, each named from the one before. A relative one gets
 *  a `./`, so that `-x`, `&x` or `c:` at its start still reads as a path. */
export function joinDirectories(directories: readonly string[]): string {
  let joined = "";
  for (const directory of directories)
    if (directory !== "") joined = under(joined, directory);
  return joined === "" || /^[/~]/.test(joined) ? joined : `./${joined}`;
}
