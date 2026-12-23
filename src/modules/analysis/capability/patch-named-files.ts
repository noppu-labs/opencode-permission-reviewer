// The files a patch command names and writes: its original, or its -o file, and its -r file.

import { UNRESOLVED_EXPANSION } from "../git/git-execution-directory.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import { joinDirectories } from "./named-directory.ts";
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

/** With BSD patch the rest of a word after `-b` is a suffix; with GNU patch it
 *  is more options. */
const READINGS: readonly OptionSpec[] = [PATCH, { ...PATCH, optional: "b" }];

interface PatchFiles {
  files: string[];
  /** The `-d` directories joined; the files are named from it. */
  directory: string;
  /** An expansion such as `$X`, `*` or `~user` hides one of them. */
  expanded: boolean;
}

/** The files in each reading of the options. */
export function patchNamedFiles(args: readonly ShellToken[]): PatchFiles[] {
  const words = args.map(literalWord);
  return READINGS.map((spec) => scanOptions(words, spec))
    .filter(({ seen }) => !seen.has("C"))
    .map((scanned) => {
      const directory = joinDirectories(valuesFor(scanned, "d"));
      const expanded =
        UNRESOLVED_EXPANSION.test(directory) || /^~[^/]/.test(directory);
      return { files: patchedFiles(scanned), directory, expanded };
    });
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
