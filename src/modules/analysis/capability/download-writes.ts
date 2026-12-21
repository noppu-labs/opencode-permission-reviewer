// Where curl, wget and sponge write: the files their output options, their URLs or their operand name.

import type { WriteTargets } from "./archive-extraction-targets.ts";
import { type OptionSpec, scanOptions } from "./option-scan.ts";

/** The letters of a group written with spaces for reading. */
function letters(groups: string): string {
  return groups.replaceAll(" ", "");
}

/** Short options that take a value, so the value is not read as an operand or an output name.
 *  curl matches long options exactly, so each is listed in full. */
const CURL: OptionSpec = {
  valued: letters("AbcC dDeE FHKm oPQr tTuU wxXy Yz"),
  long: {
    output: [8, "value", "o"],
    "output-dir": [12, "value", "dir"],
    "dump-header": [13, "value", "o"],
    "cookie-jar": [12, "value", "o"],
    trace: [7, "value", "o"],
    "trace-ascii": [13, "value", "o"],
    "remote-name": [13, "none", "O"],
    "remote-name-all": [17, "none", "O"],
    "remote-header-name": [20, "none", "J"],
  },
};
const WGET: OptionSpec = {
  valued: letters("Ooa Pei UtT Qwl IXD AR"),
  long: {
    "output-document": [10, "value", "O"],
    "output-file": [10, "value", "log"],
    "append-output": [10, "value", "log"],
    "directory-prefix": [6, "value", "P"],
    recursive: [6, "none", "r"],
    mirror: [4, "none", "r"],
  },
};
const SPONGE: OptionSpec = { valued: "" };

/** A word for a file whose name the tool takes from the response. */
const ANY_NAME = "*";

/** The last path segment of a URL, which is the name a download is saved under. */
function urlName(url: string): string | undefined {
  const rest = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "");
  // The query starts at the first `?` or `#` after the last line break, as
  // `/[?#].*$/` had it (`.` stops at a line break).
  const lastLine =
    Math.max(
      ...["\n", "\r", "\u2028", "\u2029"].map((b) => rest.lastIndexOf(b)),
    ) + 1;
  const query = rest.slice(lastLine).search(/[?#]/);
  const path = query === -1 ? rest : rest.slice(0, lastLine + query);
  const name = path.split("/").at(-1);
  return name === undefined || name === "" ? undefined : name;
}

function under(directory: string | undefined, name: string): string {
  return directory === undefined ? name : `${directory}/${name}`;
}

/** Each name under the directory; one that is already a path of its own is
 *  also kept as written, since the tool may not join it. */
function placed(directory: string | undefined, names: string[]): string[] {
  if (directory === undefined) return names;
  return names.flatMap((name) =>
    /^[/~]/.test(name)
      ? [name, under(directory, name)]
      : [under(directory, name)],
  );
}

/** The values taken by the options recorded under `keys`; `-` is standard output. */
function taken(
  values: readonly [string, string][],
  ...keys: string[]
): string[] {
  return values
    .filter(([name, value]) => keys.includes(name) && value !== "-")
    .map(([, value]) => value);
}

/** One curl transfer's files: -o and its relatives, and the remote name of each URL
 *  under -O. A -J name comes from the response, so any name may result. */
function curlTransfer(words: readonly string[]): string[] {
  const { operands, seen, values } = scanOptions(words, CURL);
  const directory = taken(values, "dir").at(-1);
  const remote = seen.has("O")
    ? operands.flatMap((url) => urlName(url) ?? [])
    : [];
  if (seen.has("O") && seen.has("J")) remote.push(ANY_NAME);
  return [
    ...placed(directory, taken(values, "o", "D", "c")),
    ...remote.map((name) => under(directory, name)),
  ];
}

/** Each transfer after `--next` has options of its own. */
export function curlTargets(words: readonly string[]): WriteTargets {
  const transfers: string[][] = [[]];
  for (const word of words) {
    if (word === "--next") transfers.push([]);
    else transfers.at(-1)?.push(word);
  }
  return { paths: transfers.flatMap(curlTransfer) };
}

/** wget -O FILE, its log files, and with no -O the name of each URL under -P. */
export function wgetTargets(words: readonly string[]): WriteTargets {
  const { operands, seen, values } = scanOptions(words, WGET);
  const logs = taken(values, "log", "o", "a");
  if (seen.has("O")) return { paths: [...taken(values, "O"), ...logs] };
  const directory = taken(values, "P").at(-1);
  const names =
    seen.has("r") || seen.has("m")
      ? [ANY_NAME]
      : operands.map((url) => urlName(url) ?? "index.html");
  return { paths: [...names.map((name) => under(directory, name)), ...logs] };
}

export function spongeTargets(words: readonly string[]): WriteTargets {
  return { paths: scanOptions(words, SPONGE).operands };
}
