// Where tar extraction and unzip write: their -C or -d directories, or where they run.

import { type OptionSpec, scanOptions } from "./option-scan.ts";

/** The paths a command writes, relative ones from where it runs. */
export interface WriteTargets {
  paths: readonly string[];
  /** What the command writes may land anywhere. */
  anywhere?: boolean;
}

/** GNU tar and bsdtar short options that take a value. */
const TAR: OptionSpec = {
  valued: "CFHIKLNTVXbfgs",
  long: {
    directory: [5, "value", "C"],
    cd: [4, "value", "C"],
    extract: [5, "none", "x"],
    get: [4, "none", "x"],
    "absolute-names": [4, "none", "P"],
    "absolute-paths": [4, "none", "P"],
    insecure: [4, "none", "P"],
    "one-top-level": [4, "optional", "C"],
  },
};
/** -P keeps absolute and climbing entry names. H, L and s take a value in
 *  one of GNU tar and bsdtar only, so the word read as theirs may be a -C. */
const TAR_ANYWHERE = ["P", "H", "L", "s"];
const UNZIP: OptionSpec = { valued: "dIOP" };
/** unzip options that list, test or print the archive instead of extracting. */
const UNZIP_NO_FILES = ["c", "l", "p", "t", "v", "z", "Z"];

/** An extracting tar writes in each -C directory, each relative one under
 *  the one before, and where it runs: a member named before a -C, or after
 *  an option whose value a -C may be, lands there. Its first word, when it has
 *  no dash, bundles letters whose values are the words after it. */
export function tarTargets(words: readonly string[]): WriteTargets {
  const { seen, values } = scanOptions(bundledTarOptions(words), TAR);
  if (!seen.has("x")) return { paths: [] };
  const paths: string[] = [];
  let directory: string | undefined;
  for (const [key, value] of values) {
    if (key !== "C") continue;
    directory =
      directory === undefined || /^[/~]/.test(value)
        ? value
        : `${directory}/${value}`;
    paths.push(directory);
  }
  return {
    paths: [".", ...paths],
    anywhere: TAR_ANYWHERE.some((letter) => seen.has(letter)),
  };
}

function bundledTarOptions(words: readonly string[]): readonly string[] {
  const [first, ...rest] = words;
  if (first === undefined || first.startsWith("-")) return words;
  const expanded: string[] = [];
  for (const letter of first) {
    expanded.push(`-${letter}`);
    const value = TAR.valued.includes(letter) ? rest.shift() : undefined;
    if (value !== undefined) expanded.push(value);
  }
  return [...expanded, ...rest];
}

/** unzip extracts into its -d directory, or where it runs without one; it
 *  takes -d and -x after the archive and `--` too. With -: an entry may
 *  climb out of it. */
export function unzipTargets(words: readonly string[]): WriteTargets {
  const options = words.filter((word) => word !== "--");
  const { seen, values } = scanOptions(options, UNZIP);
  if (listsOnly(options)) return { paths: [] };
  const paths = values.filter(([key]) => key === "d").map(([, value]) => value);
  return { paths: paths.length > 0 ? paths : ["."], anywhere: seen.has(":") };
}

/** Whether an option before the archive lists, tests or prints it. A `-`
 *  inside a cluster turns the letters after it off. */
function listsOnly(options: readonly string[]): boolean {
  const archive = options.findIndex((word) => !word.startsWith("-"));
  const leading = archive < 0 ? options : options.slice(0, archive);
  if (leading.some((word) => word.includes("-", 1))) return false;
  const { seen } = scanOptions(leading, UNZIP);
  return UNZIP_NO_FILES.some((letter) => seen.has(letter));
}
