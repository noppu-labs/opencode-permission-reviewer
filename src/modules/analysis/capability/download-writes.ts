// Where curl, wget and sponge write: the file their output option or operand names.

import type { WriteTargets } from "./archive-extraction-targets.ts";
import { type OptionSpec, scanOptions } from "./option-scan.ts";

/** The letters of a group written with spaces for reading. */
function letters(groups: string): string {
  return groups.replaceAll(" ", "");
}

/** Short letters of curl and wget that take a value, so the value is not read
 *  as the operand or as an output name. */
const CURL: OptionSpec = {
  valued: letters("AbcC dDeE FHKm oPQr tTuU wxXy Yz"),
  long: {
    output: [8, "value", "o"],
    "output-dir": [12, "value", "dir"],
  },
};
const WGET: OptionSpec = {
  valued: letters("Ooa Pei UtT Qwl IXD AR"),
  long: { "output-document": [10, "value", "O"] },
};
const SPONGE: OptionSpec = { valued: "" };

/** The file a download tool names for its body; `-` is standard output. */
function outputFiles(
  words: readonly string[],
  spec: OptionSpec,
  key: string,
): string[] {
  const { values } = scanOptions(words, spec);
  return values
    .filter(([name, value]) => name === key && value !== "-")
    .map(([, value]) => value);
}

/** curl -o FILE (or --output), each under --output-dir when one is given. */
export function curlTargets(words: readonly string[]): WriteTargets {
  const { values } = scanOptions(words, CURL);
  const directory = values.filter(([key]) => key === "dir").at(-1)?.[1];
  const files = outputFiles(words, CURL, "o");
  return {
    paths:
      directory === undefined
        ? files
        : files.map((file) =>
            file.startsWith("/") ? file : `${directory}/${file}`,
          ),
  };
}

export function wgetTargets(words: readonly string[]): WriteTargets {
  return { paths: outputFiles(words, WGET, "O") };
}

/** sponge FILE writes the file after reading all of standard input. */
export function spongeTargets(words: readonly string[]): WriteTargets {
  return { paths: scanOptions(words, SPONGE).operands };
}
