// Which file an interpreter opens for the script path it is given.

import { normalize } from "node:path";
import { withoutTrailingSlashes } from "../../../utils/trailing-slashes.ts";
import { evidenceSourcePath } from "../files/evidence-source-path.ts";

// These may open another file than the path they are given names: bun resolves some forms of the path
// as text, and a path whose file is missing. deno and tsx are not measured.
const UNSETTLED_INTERPRETERS = new Set(["bun", "deno", "tsx"]);

export interface InterpreterScript {
  interpreter: string;
  path: string;
}

function withoutEndSlash(path: string): string {
  return withoutTrailingSlashes(path) || "/";
}

export interface ScriptSource {
  /** What the reader opens. */
  path: string;
  /** What the evidence calls it: one name, one record. */
  name: string;
  /** The interpreter may run another file. */
  ambiguous: boolean;
}

/** node resolves a script, preload or test file as text from its real working directory, so a `..`
 *  drops the name before it even when that is a link, a file or missing. */
export async function scriptSource(
  { interpreter, path }: InterpreterScript,
  directory: string,
): Promise<ScriptSource> {
  const text = withoutEndSlash(normalize(path));
  const [opened, asText] = await Promise.all([
    evidenceSourcePath(directory, path),
    evidenceSourcePath(directory, text),
  ]);
  const differs = opened.name !== asText.name;
  if (interpreter === "node")
    return {
      path: differs ? text : withoutEndSlash(path),
      name: asText.name,
      ambiguous: false,
    };
  return {
    path,
    name: opened.name,
    ambiguous: differs && UNSETTLED_INTERPRETERS.has(interpreter),
  };
}
