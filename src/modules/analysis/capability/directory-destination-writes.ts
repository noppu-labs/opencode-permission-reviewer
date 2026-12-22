// The files a copy, move, link, install or transfer into a directory creates there: the destination plus each source's name.

import { withoutTrailingSlashes } from "../../../utils/trailing-slashes.ts";
import {
  isRemoteMutationOperand,
  mutationOperands,
} from "./mutation-operands.ts";

const INTO_DIRECTORY_TOOLS = new Set([
  "cp",
  "mv",
  "ln",
  "link",
  "symlink",
  "install",
  "rsync",
  "scp",
]);
const TRANSFER_TOOLS = new Set(["rsync", "scp"]);
/** Options after which the destination is the file itself. */
const NO_DIRECTORY = /^(?:-[A-Za-z]*T|--no-target-directory)$/;

function nameOf(source: string, transfer: boolean): string | undefined {
  if (transfer && /\/\.?$/.test(source)) return undefined;
  const path = transfer ? source.replace(/^[^/]*:/, "") : source;
  const name = withoutTrailingSlashes(path).split("/").at(-1);
  return name === undefined || name === "" || name === "." || name === ".."
    ? undefined
    : name;
}

/** `DEST/name` for each source. Only the file system says whether DEST is a
 *  directory, so when it is a file the extra target names nothing. A transfer
 *  to a remote host, or of a directory's contents (`src/`), has none. */
export function directoryDestinationWrites(
  base: string,
  cmd: ReadonlyArray<{ value: string }>,
): string[] {
  if (!INTO_DIRECTORY_TOOLS.has(base)) return [];
  if (base === "install" && cmd.some(({ value }) => /^-[A-Za-z]*d/.test(value)))
    return [];
  const transfer = TRANSFER_TOOLS.has(base);
  if (!transfer && cmd.some(({ value }) => NO_DIRECTORY.test(value))) return [];
  const { sources, destinations } = mutationOperands(base, cmd);
  const [destination] = destinations;
  if (destination === undefined) return [];
  if (transfer && isRemoteMutationOperand(destination)) return [];
  const directory = withoutTrailingSlashes(destination);
  return sources.flatMap((source) => {
    const name = nameOf(source, transfer);
    return name === undefined ? [] : [`${directory}/${name}`];
  });
}
