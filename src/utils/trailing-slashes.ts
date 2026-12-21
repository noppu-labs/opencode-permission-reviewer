/** `path` without the slashes it ends with. A loop rather than `/\/+$/`,
 *  which backtracks on long runs of slashes. */
export function withoutTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path[end - 1] === "/") end--;
  return path.slice(0, end);
}
