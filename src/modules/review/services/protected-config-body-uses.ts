// The commands that are known not to hand the text of a here-document to a shell.

import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { LEADING_WORD } from "../../analysis/reads/command-lines.ts";
import { outputsOf } from "../../analysis/reads/outputs.ts";
import { readOnlyCommand } from "../../analysis/reads/read-only-command.ts";
import { MOVES } from "../../analysis/reads/tools.ts";
import { readWord } from "../../analysis/reads/word-reading.ts";
import { shellBasename } from "../../analysis/shell/shell-lexer.ts";
import { normalizeShellRedirections } from "../../analysis/shell/shell-redirections.ts";
import type {
  ShellSegment,
  ShellToken,
} from "../../analysis/shell/shell-token.ts";
import { segmentsReach } from "./shell-pattern-segments.ts";

/** A plain name whose ending says that the file holds no shell text. Formats
 *  that may hold commands, such as JSON and YAML, are not among them. */
export const TEXT_FILE =
  /^[\w@./][\w@%+:,./=-]*\.(?:md|txt|csv|html|css|sql|[cm]?[jt]sx?|py|rb|go|rs)$/;
/** An interpreter with a script file and no option before it. */
const RUNS_SCRIPT =
  /^(?:python3? ([\w@./][\w@%+:,./=-]*\.py)|(?:node|bun|bun run|bun test) ([\w@./][\w@%+:,./=-]*\.[cm]?[jt]sx?))(?: |$)/;
/** Tools of a project. None runs a shell file that a here-document may write.
 *  Without a script of that name, `bun run` and `yarn run` start a program, so
 *  they are known only with no word after the name. */
const PROJECT_COMMAND = new RegExp(
  `^(?:${[
    "(?:bun|npm|pnpm|yarn) test",
    "(?:bun|yarn) run [\\w:-]+$",
    "p?npm run [\\w:-]+",
    "git commit",
    "mkdir",
    "(?:npx|pnpm exec|bunx) (?:biome|tsc|eslint|prettier|vitest|jest)",
    "(?:uv run )?pytest",
    "ruff",
    "cargo (?:build|test|check|clippy)",
    "go (?:build|test|vet)",
  ].join("|")})(?: |$)`,
);
/** Options with which `go` and `cargo` start another program. */
const STARTS_ANOTHER =
  /^(?:go|cargo) .*--?(?:exec|toolexec|vettool|extld|config)(?:[= ]|$)/s;
/** One `d` or `s/x/y/` for all lines, one line or the lines with a pattern. */
const SED_EDIT =
  /^(?:(?:\d+|\$|\/(?:[^/\\\n]|\\[^\n])+\/)d|\d*s\/(?:[^/\\\n]|\\[^\n])+\/(?:[^/\\\n]|\\[^\n])*\/g?)$/;
/** A variable of the project before a program. The names left out choose which
 *  program runs or where it finds its settings. */
const PLAIN_SETTING = /^(?!(?:PATH|ENV|SHELL|HOME)=)[A-Z]+=[\w,-]*$/;
/** A group or a sign of zsh, whose parts cannot be compared one by one. */
const UNCLEAR_PATTERN = /[{}^#(]|.~/;

export const isPipe = (separator: string | undefined): boolean =>
  separator === "|" || separator === "|&";

/** Whether `text` holds the name of one of `files`, however it is spelled. */
export function holdsName(text: string, files: readonly string[]): boolean {
  // Letters that a file system may take for the same one become the same.
  const fold = (name: string): string =>
    name.normalize("NFKC").toUpperCase().toLowerCase();
  const folded = fold(text);
  return files.some((file) => folded.includes(fold(shellBasename(file))));
}

/** Whether a word may stand for one of `files`: by its name, by a pattern, or
 *  by a variable. */
export function mayName(word: ShellToken, files: readonly string[]): boolean {
  if (/[$`]/.test(word.value) && readWord(word)?.literal !== true) return true;
  const text = word.value.replace(/['"\\]/g, "");
  // A character class holds the same signs that end a name elsewhere.
  const parts = [...text.split(/[\s/]+/), ...text.split(/[\s/=:;|&()<>]+/)];
  return (
    holdsName(text, files) ||
    (files.length > 0 && UNCLEAR_PATTERN.test(text)) ||
    files.some((file) =>
      parts.some((part) => segmentsReach(part, shellBasename(file))),
    )
  );
}

/** `sed -i` with one plain edit of one text file. */
function editsPlainly([option, ...rest]: readonly ShellToken[]): boolean {
  const [script, file, ...more] = rest[0]?.value === "" ? rest.slice(1) : rest;
  return (
    option?.raw === "-i" &&
    script !== undefined &&
    readWord(script)?.literal === true &&
    SED_EDIT.test(script.value) &&
    TEXT_FILE.test(file?.value ?? "") &&
    more.length === 0
  );
}

/** Whether `words`, a command that may write, leaves `files` as text: a
 *  removal, a small edit, or a tool or script that is not given one of them. */
function isKnownWriter(
  words: readonly ShellToken[],
  tokens: readonly ShellToken[],
  files: readonly string[],
): boolean {
  const line = words.map(({ value }) => value).join(" ");
  if (/^(?:rm|git (?:add|rm))(?: |$)/.test(line))
    return !words.some((word) => mayName(word, []));
  if (words[0]?.raw === "sed") return editsPlainly(words.slice(1));
  const [, python, javascript] = RUNS_SCRIPT.exec(line) ?? [];
  const name = python ?? javascript;
  if (
    name === undefined &&
    (!PROJECT_COMMAND.test(line) || STARTS_ANOTHER.test(line))
  )
    return false;
  const script = words.find(({ value }) => value === name);
  return !tokens.some((token) => token !== script && mayName(token, files));
}

/** Whether `segment` is known to hand none of `files` to a shell or to a
 *  program that the text does not show. `text` is the command without its
 *  here-documents, and has no group and no substitution. */
export function isKnownUse(
  segment: ShellSegment,
  parsed: ParsedCommand,
  text: string,
  files: readonly string[],
): boolean {
  const { tokens, redirections } = normalizeShellRedirections(segment.tokens);
  const words = tokens.slice(tokens[0]?.raw === "time" ? 1 : 0);
  const isSet = PLAIN_SETTING.test(words[0]?.raw ?? "");
  while (PLAIN_SETTING.test(words[0]?.raw ?? "")) words.shift();
  const first = words[0]?.raw ?? "";
  if (isSet && !/^(?:python3?|node|bun|bunx)$/.test(first)) return false;
  // The start of a group, or a variable for the commands after it.
  if (LEADING_WORD.has(first) || /^(?:for|read)$|=/.test(first)) return false;
  const found = readOnlyCommand(text, {
    ...parsed,
    segments: [segment],
    heredocs: [],
    stdinCode: false,
  });
  if (found?.outputs.length === 0) {
    // In another folder, git may start a program that its settings name.
    const moves = parsed.segments.some((other) =>
      other.tokens.some(({ value }) => MOVES.has(value)),
    );
    return !(found.readsRepository && moves);
  }
  return (
    /^\w+$/.test(first) &&
    !isPipe(segment.precededBy) &&
    outputsOf(redirections)?.length === 0 &&
    isKnownWriter(words, segment.tokens, files)
  );
}
