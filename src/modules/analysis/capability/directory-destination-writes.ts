// The files a copy, move, link or install into a directory creates there: the directory plus each source's name.

import { mutationOperands } from "./mutation-operands.ts";

const INTO_DIRECTORY_TOOLS = new Set([
  "cp",
  "mv",
  "ln",
  "link",
  "symlink",
  "install",
]);

function nameOf(source: string): string | undefined {
  const name = source.replace(/\/+$/, "").split("/").at(-1);
  return name === undefined || name === "" || name === "." || name === ".."
    ? undefined
    : name;
}

/** `DEST/name` for each source: where the file lands when the destination is
 *  a directory (`-t DIR`, `.`, `..`, `~`, a word ending in `/`, or a
 *  directory only the file system can tell). When the destination is a file,
 *  the extra target names nothing. */
export function directoryDestinationWrites(
  base: string,
  cmd: ReadonlyArray<{ value: string }>,
): string[] {
  if (!INTO_DIRECTORY_TOOLS.has(base)) return [];
  const { sources, destinations } = mutationOperands(base, cmd);
  const [destination] = destinations;
  if (destination === undefined) return [];
  const directory = destination.replace(/\/+$/, "");
  return sources.flatMap((source) => {
    const name = nameOf(source);
    return name === undefined ? [] : [`${directory}/${name}`];
  });
}
