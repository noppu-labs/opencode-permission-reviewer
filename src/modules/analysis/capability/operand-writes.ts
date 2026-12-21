// Writes of the tools that name their targets as operands or option values: touch, mkdir, sed -i, perl -i, tar extraction and unzip.

import { elementAt } from "../../../utils/element-at.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import {
  tarTargets,
  unzipTargets,
  type WriteTargets,
} from "./archive-extraction-targets.ts";
import {
  type AnalysisRoots,
  type CapabilityFacts,
  recordWrite,
} from "./capability-facts.ts";
import { curlTargets, spongeTargets, wgetTargets } from "./download-writes.ts";
import { literalWord, type OptionSpec, scanOptions } from "./option-scan.ts";

const TOUCH: OptionSpec = {
  valued: "Adrt",
  long: {
    date: [3, "value", "d"],
    reference: [3, "value", "r"],
    time: [3, "value", "time"],
  },
};
const MKDIR: OptionSpec = {
  valued: "m",
  long: { mode: [3, "value", "m"], context: [3, "optional", "Z"] },
};
// -I is BSD's in-place option with a separate suffix; read as GNU, the suffix is the script.
const SED: OptionSpec = {
  valued: "ef",
  optional: "iI",
  long: {
    expression: [3, "value", "e"],
    file: [4, "value", "f"],
    "in-place": [3, "optional", "i"],
  },
};
const WRITERS: ReadonlyMap<string, (words: readonly string[]) => WriteTargets> =
  new Map([
    ["touch", touchTargets],
    ["mkdir", mkdirTargets],
    ["sed", sedTargets],
    ["gsed", sedTargets],
    ["perl", perlTargets],
    ["tar", tarTargets],
    ["gtar", tarTargets],
    ["bsdtar", tarTargets],
    ["unzip", unzipTargets],
    ["curl", curlTargets],
    ["wget", wgetTargets],
    ["sponge", spongeTargets],
  ]);

export function classifyOperandWrites(
  cmd: ShellToken[],
  base: string,
  facts: CapabilityFacts,
  roots: AnalysisRoots,
): void {
  const writer = WRITERS.get(base);
  if (writer === undefined) return;
  const { paths, anywhere } = writer(cmd.slice(1).map(literalWord));
  for (const path of paths) {
    recordWrite(facts, path, roots);
    if (anywhere === true || landsAnywhere(path)) {
      facts.workspaceWrite = true;
      facts.externalWrite = true;
    }
  }
}

/** A target the shell may turn into a path anywhere: a parameter, command or
 *  brace expansion, `~user`, or a glob that is absolute, climbs or matches a
 *  directory on the way. */
function landsAnywhere(path: string): boolean {
  if (/[$`{}]|^~[^/]/.test(path)) return true;
  if (!/[*?[]/.test(path)) return false;
  if (path.startsWith("/") || path.startsWith("~")) return true;
  if (/(?:^|\/)\.\.(?:\/|$)/.test(path)) return true;
  return /[*?[]/.test(path.slice(0, Math.max(path.lastIndexOf("/"), 0)));
}

/** The operands as GNU getopt reads them, and every word after the first
 *  operand, as a getopt that stops there reads them. */
function operandsOf(
  words: readonly string[],
  spec: OptionSpec,
): readonly string[] {
  const { operands, trailing } = scanOptions(words, spec);
  return orRunDirectory([...operands, ...trailing]);
}

/** With no file named, the files come from elsewhere (`xargs`), and they are
 *  relative to where the command runs. */
function orRunDirectory(files: readonly string[]): readonly string[] {
  return files.length > 0 ? files : ["."];
}

function touchTargets(words: readonly string[]): WriteTargets {
  return { paths: operandsOf(words, TOUCH) };
}

function mkdirTargets(words: readonly string[]): WriteTargets {
  return { paths: operandsOf(words, MKDIR) };
}

/** In-place sed edits the files after the script, or every operand when -e
 *  or -f gives the script. */
function sedTargets(words: readonly string[]): WriteTargets {
  const { operands, trailing, seen, values } = scanOptions(words, SED);
  if (!seen.has("i") && !seen.has("I")) return { paths: [] };
  const script = seen.has("e") || seen.has("f");
  const suffixes = values.filter(([key]) => key === "i").map(([, v]) => v);
  return {
    paths: [
      ...orRunDirectory([...operands.slice(script ? 0 : 1), ...trailing]),
      ...backupPaths(suffixes),
    ],
  };
}

/** A backup suffix with a `/` puts the backup in another directory. */
function backupPaths(suffixes: readonly string[]): string[] {
  return suffixes.filter((suffix) => suffix.includes("/"));
}

/** perl reads switches up to the first other word, `-` or `--`. With -i it
 *  edits the files after the program, which -e or -E gives instead of the
 *  first of those words. */
function perlTargets(words: readonly string[]): WriteTargets {
  let inPlace = false;
  let code = false;
  const suffixes: string[] = [];
  let index = 0;
  for (; index < words.length; index += 1) {
    const word = elementAt(words, index, "words");
    if (word === "--") index += 1;
    if (word === "--" || !word.startsWith("-") || word === "-") break;
    const cluster = perlCluster(word);
    inPlace ||= cluster.suffix !== undefined;
    if (cluster.suffix !== undefined) suffixes.push(cluster.suffix);
    code ||= cluster.code;
    if (cluster.takesNext) index += 1;
  }
  if (!inPlace) return { paths: [] };
  return {
    paths: [
      ...orRunDirectory(words.slice(code ? index : index + 1)),
      ...backupPaths(suffixes),
    ],
  };
}

/** perl switches that take the rest of their word as a value. */
const PERL_ATTACHED = "CDFMVmx";
/** -l and -0 take the digits after them and -d a `t`, and the word goes on;
 *  after `:` or `=` -d takes the rest of it. */
const PERL_DIGITS: Readonly<Record<string, RegExp>> = {
  l: /^[0-7]*/,
  "0": /^(?:x[\da-fA-F]*|[0-7]*)/,
  d: /^t?(?:[:=].*)?/,
};

/** A cluster's -i suffix, when it has -i, whether it gives the program,
 *  and whether its last switch takes the next word. */
function perlCluster(word: string): {
  suffix?: string;
  code: boolean;
  takesNext: boolean;
} {
  let code = false;
  for (let at = 1; at < word.length; at += 1) {
    const letter = word.charAt(at);
    if (letter === "i")
      return { suffix: word.slice(at + 1), code, takesNext: false };
    if ("eEI".includes(letter)) {
      code ||= letter !== "I";
      return { code, takesNext: at === word.length - 1 };
    }
    if (PERL_ATTACHED.includes(letter)) break;
    at += PERL_DIGITS[letter]?.exec(word.slice(at + 1))?.[0].length ?? 0;
  }
  return { code, takesNext: false };
}
