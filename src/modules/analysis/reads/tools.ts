// The tools a command may run and still only read, each with the forms in which it does.

import { findReads } from "./find-reads.ts";
import { gitReads } from "./git-reads.ts";
import { awkReads, printfReads, sedReads, testReads } from "./text-filters.ts";
import { type ReadsOnly, withOptions } from "./tool-rules.ts";
import type { ReadWord } from "./word-reading.ts";

/** Tools with no option that writes a file or runs a program that the command
 *  chooses. `diff -l` hands its output to the system's `pr`. */
const READERS = new Set(
  [
    "cat head tail wc ls stat du df cut tr nl rev tac paste comm cmp diff",
    "column fold fmt expand unexpand seq basename dirname realpath readlink",
    "md5 md5sum sha1sum sha256sum sha512sum shasum cksum od hexdump strings",
    "grep egrep fgrep jq echo true false : pwd date whoami id uname nproc",
    "uptime sw_vers which type printenv sleep cd pushd popd",
  ].flatMap((names) => names.split(" ")),
);
/** Tools that change the shell's directory. */
export const MOVES = new Set(["cd", "pushd", "popd"]);
/** Programs whose `--version` only prints. Left out are those that may start a
 *  copy the project names, such as yarn, pnpm and cargo. */
const PRINTS_VERSION = new Set(
  "opencode node bun npm python3 python git".split(" "),
);
/** Those that also take `-v` for it. */
const SHORT_VERSION = new Set(["node", "bun", "npm"]);
/** Where a tool of the system is when it is named by its full path. */
const SYSTEM_DIRECTORY = /^\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?bin\//;

const SORT = withOptions({
  flags:
    /^(?:-[bdfghinRrMVuzcCs]+|-[kt].+|--(?:unique|reverse|numeric-sort|version-sort|human-numeric-sort|key=.+|field-separator=.+))$/,
  values: /^-[bdfghinRrMVuzs]*[kt]$/,
});
const UNIQ = withOptions({
  flags: /^(?:-[cdui]+|-[fsw]\d+|--(?:count|repeated|unique|ignore-case))$/,
  values: /^-[fsw]$/,
  operands: 1,
});
const TREE = withOptions({
  flags:
    /^(?:-[adfshipugDFCNtrv]+|-L\d+|--(?:dirsfirst|noreport|gitignore|du|prune))$/,
  values: /^-[LIP]$/,
});
const FILE = withOptions({
  flags: /^(?:-[bhiILkNrs]+|--(?:brief|mime|mime-type))$/,
});
const RG = withOptions({
  flags:
    /^(?:-[nNilLcovwFSsUuHhIPxap0]+|-[egtTABCmMjrd].+|--(?:files|hidden|no-ignore|no-heading|heading|json|count|count-matches|files-with-matches|files-without-match|fixed-strings|ignore-case|smart-case|case-sensitive|line-number|no-line-number|no-filename|with-filename|only-matching|word-regexp|multiline|multiline-dotall|pcre2|sort=\w+|sortr=\w+|color=\w+|glob=.+|type=.+|max-count=\d+|max-depth=\d+|context=\d+|stats|trim|follow|null|vimgrep|column|text|invert-match|no-messages|type-list|version))$/,
  values:
    /^(?:-[nNilLcovwFSsUuHhIPxap0]*[egtTABCmMjrd]|--(?:glob|iglob|type|type-not|regexp|max-count|max-depth|context|after-context|before-context|sort|sortr|color|max-columns|replace))$/,
});
const FD = withOptions({
  flags:
    /^(?:-[HIaLgsiupF0]+|-[tedE].+|--(?:hidden|no-ignore|absolute-path|follow|glob|full-path|type=.+|extension=.+|max-depth=\d+|exclude=.+))$/,
  values: /^(?:-[tedE]|--(?:type|extension|max-depth|exclude))$/,
});
const NO_ARGUMENTS: ReadsOnly = (args: readonly ReadWord[]): boolean =>
  args.length === 0;
const LITERAL_FLAGS =
  (flags: RegExp): ReadsOnly =>
  (args: readonly ReadWord[]): boolean =>
    args.every(({ literal, text }) => literal && flags.test(text));

/** Whether `command`, given more words that the text does not show, only
 *  reads. */
function readsAnything(command: readonly ReadWord[]): boolean {
  const name = command[0];
  return (
    name === undefined ||
    (name.literal && READERS.has(toolName(name.text)) && !MOVES.has(name.text))
  );
}

/** The text for `-I` is a sign, as a name could stand for the program. */
const XARGS_FLAG = /^(?:-[0rt]+|-[nLP]\d+|-I(?:\{\}|[%@]))$/;
const XARGS_NUMBER = /^-[0rt]*[nLP]$/;
const XARGS_SIGN = /^-[0rt]*I$/;

function xargsWidth(text: string, value: ReadWord | undefined): number {
  if (XARGS_FLAG.test(text)) return 1;
  if (value?.literal !== true) return 0;
  const isKnown =
    (XARGS_NUMBER.test(text) && /^\d+$/.test(value.text)) ||
    (XARGS_SIGN.test(text) && /^(?:\{\}|[%@])$/.test(value.text));
  return isKnown ? 2 : 0;
}

const xargsReads: ReadsOnly = (args: readonly ReadWord[]): boolean => {
  let index = 0;
  while (args[index]?.literal && args[index]?.text.startsWith("-")) {
    const width = xargsWidth((args[index] as ReadWord).text, args[index + 1]);
    if (width === 0) return false;
    index += width;
  }
  return readsAnything(args.slice(index));
};

const commandReads: ReadsOnly = ([
  option,
  ...names
]: readonly ReadWord[]): boolean =>
  option?.literal === true && /^-[vV]$/.test(option.text) && names.length > 0;

/** A test whose last word is `end`. Without it, `&&` in `[[ … ]]` would make
 *  its second half look like a command. */
const closedBy =
  (end: string): ReadsOnly =>
  (args: readonly ReadWord[]): boolean =>
    args.at(-1)?.text === end && testReads(args.slice(0, -1));

const TOOLS: ReadonlyMap<string, ReadsOnly> = new Map<string, ReadsOnly>([
  ["[", closedBy("]")],
  ["[[", closedBy("]]")],
  ["awk", awkReads],
  ["break", LITERAL_FLAGS(/^\d+$/)],
  ["command", commandReads],
  ["continue", LITERAL_FLAGS(/^\d+$/)],
  ["env", NO_ARGUMENTS],
  ["exit", LITERAL_FLAGS(/^\d+$/)],
  ["fd", FD],
  ["file", FILE],
  ["find", findReads(readsAnything)],
  ["printf", printfReads],
  ["rg", RG],
  ["sed", sedReads],
  ["set", LITERAL_FLAGS(/^(?:[-+][euxo]+|pipefail|errexit|nounset|xtrace)$/)],
  ["sort", SORT],
  ["test", testReads],
  ["tree", TREE],
  ["uniq", UNIQ],
  ["wait", LITERAL_FLAGS(/^\d+$/)],
  ["xargs", xargsReads],
]);

/** The name a tool is known by, without the system directory it is in. */
function toolName(text: string): string {
  return text.replace(SYSTEM_DIRECTORY, "");
}

function printsVersion(tool: string, args: readonly ReadWord[]): boolean {
  const [option] = args;
  if (args.length !== 1 || option?.literal !== true) return false;
  return option.text === "--version"
    ? PRINTS_VERSION.has(tool)
    : option.text === "-v" && SHORT_VERSION.has(tool);
}

/** Whether the tool named `name` with these arguments writes no file. */
export function toolReads(
  name: ReadWord,
  args: readonly ReadWord[],
  { variables, moved }: { variables: Parameters<ReadsOnly>[1]; moved: boolean },
): boolean {
  if (!name.literal) return false;
  const tool = toolName(name.text);
  if (READERS.has(tool)) return true;
  if (tool === "git" && args[0]?.text !== "--version")
    return gitReads(moved)(args, variables);
  if (printsVersion(tool, args)) return true;
  return TOOLS.get(tool)?.(args, variables) === true;
}
