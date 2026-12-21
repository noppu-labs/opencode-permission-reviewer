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

/** A destination word that names a directory without looking one up. */
function namesDirectory(word: string): boolean {
  return (
    word === "." ||
    word === ".." ||
    word === "~" ||
    word.endsWith("/") ||
    word.endsWith("/.") ||
    word.endsWith("/..")
  );
}

function nameOf(source: string): string | undefined {
  const name = source.replace(/\/+$/, "").split("/").at(-1);
  return name === undefined || name === "" || name === "." || name === ".."
    ? undefined
    : name;
}

/** `DIR/name` for each source when the destination is a directory (`-t DIR`,
 *  `.`, `..`, `~` or a word ending in `/`); otherwise nothing, as the
 *  destination is then the file written. */
export function directoryDestinationWrites(
  base: string,
  cmd: ReadonlyArray<{ value: string }>,
): string[] {
  if (!INTO_DIRECTORY_TOOLS.has(base)) return [];
  const { sources, destinations, targetDirectory } = mutationOperands(
    base,
    cmd,
  );
  const [destination] = destinations;
  if (destination === undefined) return [];
  if (!targetDirectory && !namesDirectory(destination)) return [];
  const directory = destination.replace(/\/+$/, "");
  return sources.flatMap((source) => {
    const name = nameOf(source);
    return name === undefined ? [] : [`${directory}/${name}`];
  });
}
