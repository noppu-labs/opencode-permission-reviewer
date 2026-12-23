// Which file an interpreter opens for the script path it is given.

import { realpath } from "node:fs/promises";
import { normalize } from "node:path";
import {
  asksForFolder,
  type EvidenceSourcePath,
  evidenceSourcePath,
} from "../files/evidence-source-path.ts";

// bun reads some forms of a path as text, such as `bun run link/../p.js` (1.3.14 and 1.4.4), and
// every path the system cannot open. deno and tsx are not measured, so they are treated the same.
const UNSETTLED_INTERPRETERS = new Set(["bun", "deno", "tsx"]);

export interface InterpreterScript {
  interpreter: string;
  path: string;
}

export interface ScriptSource {
  /** What the reader opens. */
  path: string;
  /** What the evidence calls it when it is not read. The record of a file that is read can show
   *  another path: one read through a `..` after a link goes by its real path. */
  name: string;
  /** The interpreter may run another file. */
  ambiguous: boolean;
  /** Two scripts of one interpreter with the same key give the same record. */
  key: string;
}

function scriptSourceOf(
  path: string,
  name: string,
  ambiguous = false,
): ScriptSource {
  return {
    path,
    name,
    ambiguous,
    key: [name, asksForFolder(path), ambiguous].join("\0"),
  };
}

/** `path` without the `/` and `/.` it ends with. */
function withoutFolderEnd(path: string): string {
  let end = path.length;
  while (path.endsWith("/", end) || path.endsWith("/.", end)) end--;
  return path.slice(0, end) || "/";
}

async function sameFile(
  one: EvidenceSourcePath,
  other: EvidenceSourcePath,
): Promise<boolean> {
  if (one.opened === other.opened) return true;
  if (one.opened === undefined || other.opened === undefined) return false;
  try {
    const [real, otherReal] = await Promise.all([
      realpath(one.opened),
      realpath(other.opened),
    ]);
    return real === otherReal;
  } catch {
    return false;
  }
}

/**
 * node resolves a script, preload or test file as text from its real working directory, so a `..`
 * drops the name before it even when that is a link, a file or missing. bun does the same with a
 * path that ends in `/` or `/.`, and both then run the file before that end.
 */
export async function scriptSource(
  { interpreter, path }: InterpreterScript,
  directory: string,
): Promise<ScriptSource> {
  const unsettled = UNSETTLED_INTERPRETERS.has(interpreter);
  if (interpreter !== "node" && !unsettled)
    return scriptSourceOf(
      path,
      (await evidenceSourcePath(directory, path)).name,
    );
  const file = withoutFolderEnd(path);
  const text = normalize(file);
  const [opened, asText] = await Promise.all([
    evidenceSourcePath(directory, file),
    evidenceSourcePath(directory, text),
  ]);
  if (opened.name === asText.name) return scriptSourceOf(file, asText.name);
  const readsText =
    interpreter === "node" || (interpreter === "bun" && asksForFolder(path));
  if (
    readsText ||
    (await sameFile(
      await evidenceSourcePath(directory, file, "dropped"),
      asText,
    ))
  )
    return scriptSourceOf(text, asText.name);
  return scriptSourceOf(file, opened.name, true);
}
