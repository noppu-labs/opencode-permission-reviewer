// Which file an interpreter opens for the script path it is given.

import { realpath } from "node:fs/promises";
import { normalize } from "node:path";
import type { ExecutedScript } from "../../analysis/walk/interpreter-short-options.ts";
import {
  asksForFolder,
  type EvidenceSourcePath,
  evidenceSourcePath,
  pathsAreText,
} from "../files/evidence-source-path.ts";

// bun reads some forms of a path as text, such as `bun run link/../p.js` (1.3.14 and 1.4.4), and
// every path the system cannot open. deno and tsx are treated the same, except that a path ending in
// `/` or `/.` is not taken as text for them.
const UNSETTLED_INTERPRETERS = new Set(["bun", "deno", "tsx"]);

export interface InterpreterScript extends ExecutedScript {
  interpreter: string;
}

export type ScriptSource = {
  /** Scripts of one interpreter with the same key share the record of the first one. */
  key: string;
} & (
  | {
      ambiguous: false;
      /** What the reader opens. */
      path: string;
    }
  | {
      /** The interpreter may run another file. */
      ambiguous: true;
      /** What the evidence calls it. For any other script the reader picks the path of the
       *  record. */
      name: string;
    }
);

function readable(path: string, name: string): ScriptSource {
  return {
    ambiguous: false,
    path,
    key: [name, asksForFolder(path)].join("\0"),
  };
}

function withoutFolderEnd(path: string): string {
  let end = path.length;
  while (path.endsWith("/", end) || path.endsWith("/.", end)) end--;
  return path.slice(0, end) || path.slice(0, 1);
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
 * path that ends in `/` or `/.`. Both run a script given with that end as the file before it. node
 * refuses a preload or test file given that way, and the file is shown all the same.
 */
export async function scriptSource(
  { interpreter, path }: InterpreterScript,
  directory: string,
): Promise<ScriptSource> {
  const unsettled = UNSETTLED_INTERPRETERS.has(interpreter);
  if (pathsAreText() || (interpreter !== "node" && !unsettled))
    return readable(path, (await evidenceSourcePath(directory, path)).name);
  const file = withoutFolderEnd(path);
  const text = normalize(file);
  const [opened, asText] = await Promise.all([
    evidenceSourcePath(directory, file),
    evidenceSourcePath(directory, text),
  ]);
  if (opened.name === asText.name) return readable(file, asText.name);
  const readsText =
    interpreter === "node" || (interpreter === "bun" && asksForFolder(path));
  if (
    readsText ||
    (await sameFile(
      await evidenceSourcePath(directory, file, "dropped"),
      asText,
    ))
  )
    return readable(text, asText.name);
  return {
    ambiguous: true,
    name: opened.name,
    key: [opened.name, "ambiguous"].join("\0"),
  };
}
