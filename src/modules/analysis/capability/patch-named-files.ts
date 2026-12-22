// The files a patch command names and writes: its original, or its -o file, and its -r file.

import { UNRESOLVED_EXPANSION } from "../git/git-execution-directory.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import {
  literalWord,
  type OptionSpec,
  type ScannedOptions,
  scanOptions,
} from "./option-scan.ts";

/** The options of GNU and BSD patch. Each shortest prefix is the one either
 *  accepts, since the other then stops with an error. */
const PATCH: OptionSpec = {
  valued: "BDFVYdgioprxz",
  long: {
    prefix: [4, "value", "B"],
    ifdef: [4, "value", "D"],
    fuzz: [4, "value", "F"],
    "version-control": [10, "value", "V"],
    "basename-prefix": [5, "value", "Y"],
    directory: [4, "value", "d"],
    get: [3, "value", "g"],
    input: [4, "value", "i"],
    output: [3, "value", "o"],
    strip: [4, "value", "p"],
    "reject-file": [5, "value", "r"],
    "reject-format": [11, "value", "reject-format"],
    "read-only": [5, "value", "read-only"],
    "quoting-style": [5, "value", "quoting-style"],
    debug: [4, "value", "x"],
    suffix: [4, "value", "z"],
    merge: [3, "optional", "merge"],
    "dry-run": [4, "none", "C"],
    check: [4, "none", "C"],
  },
};

/** The files, joined to the -d directories. Where the shell expands one of
 *  those, `expanded` is set and the files stand as named from it. */
export function patchNamedFiles(args: readonly ShellToken[]): {
  files: string[];
  expanded: boolean;
} {
  const scanned = scanOptions(args.map(literalWord), PATCH);
  if (scanned.seen.has("C")) return { files: [], expanded: false };
  const files = patchedFiles(scanned);
  const directory = valuesFor(scanned, "d").reduce(under, "");
  if (UNRESOLVED_EXPANSION.test(directory) || /^~[^/]/.test(directory))
    return { files, expanded: true };
  return {
    files: files.map((file) => under(directory, file)),
    expanded: false,
  };
}

function valuesFor({ values }: ScannedOptions, key: string): string[] {
  return values.filter(([name]) => name === key).map(([, value]) => value);
}

/** With -o the original is only read. */
function patchedFiles(scanned: ScannedOptions): string[] {
  const outputs = valuesFor(scanned, "o");
  return [
    ...(outputs.length > 0 ? outputs : scanned.operands.slice(0, 1)),
    ...valuesFor(scanned, "r"),
  ];
}

/** `path` as named from `directory`; patch applies each -d from the one before. */
function under(directory: string, path: string): string {
  return directory === "" || /^[/~]/.test(path) ? path : `${directory}/${path}`;
}
