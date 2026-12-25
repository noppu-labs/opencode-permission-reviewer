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
import { tooLongToCompare } from "./protected-config-reach.ts";
import { segmentsReach } from "./shell-pattern-segments.ts";

/** A plain name whose ending says that the file holds no shell text. Formats
 *  that may hold commands, such as JSON and YAML, are not among them. */
export const TEXT_FILE =
  /^[\w@./][\w@%+:,./=-]*\.(?:md|txt|csv|html|css|sql|[cm]?[jt]sx?|py|rb|go|rs)$/;
export const NOTE = /\.(?:md|txt)$/;
/** An interpreter with a script file and no option before it. */
const RUNS_SCRIPT =
  /^(?:python3? ([\w@./][\w@%+:,./=-]*\.py)|(?:node|bun|bun run|bun test) ([\w@./][\w@%+:,./=-]*\.[cm]?[jt]sx?))(?: |$)/;
/** Tools of a project. None runs a shell file that a here-document may write. A
 *  package script, `go` and `cargo` may start a program with their words, so a
 *  script is known only alone, and those two only with the words listed. */
const PROJECT_COMMAND = new RegExp(
  `^(?:${[
    "(?:npm|pnpm|yarn) test$",
    "(?:bun|npm|pnpm|yarn) run \\w[\\w:-]*$",
    "bun test",
    "git commit",
    "mkdir",
    "(?:npx|pnpm exec|bunx) (?:biome|tsc|eslint|prettier|vitest|jest)",
    "(?:uv run )?pytest",
    "ruff",
    "(?:go (?:build|test|vet)|cargo (?:build|test|check|clippy))(?: (?:[\\w./][\\w./@-]*|-v|-race|--release|--workspace|--all-targets|--all-features))*$",
  ].join("|")})(?: |$)`,
);
/** A `d` for one line, the last line or the lines with a pattern, or an
 *  `s/x/y/` for all lines or one numbered line. */
const SED_EDIT =
  /^(?:(?:\d+|\$|\/(?:[^/\\\n]|\\[^\n])+\/)d|\d*s\/(?:[^/\\\n]|\\[^\n])+\/(?:[^/\\\n]|\\[^\n])*\/g?)$/;
/** A variable of the project before a program. The names left out choose which
 *  program runs or where it finds its settings. Another may name a tool of a
 *  build, so its value is a number, `true` or `false`. */
const PLAIN_SETTING =
  /^(?:(?!(?:PATH|ENV|SHELL|HOME|CC|CXX|LD|PAGER|EDITOR|BROWSER)=)[A-Z]+=(?:\d+|true|false))$/;
/** A group or a sign of zsh, whose parts cannot be compared one by one. */
const UNCLEAR_PATTERN = /[{}^#(]|.~/;
/** A word of `git commit` in which these signs are text: a message wholly in
 *  quotes, or a commit such as `HEAD~1`. */
const COMMIT_TEXT = /^(?:'[^']*'|"[^"$`\\]*"|[\w./@-]+~\d*)$/;

export const isPipe = (separator: string | undefined): boolean =>
  separator === "|" || separator === "|&";

export const foldName = (name: string): string =>
  name.normalize("NFKC").toUpperCase().toLowerCase();

/** Whether `text` holds the name of one of `files`, in any letter case or
 *  Unicode form. */
export function holdsName(text: string, files: readonly string[]): boolean {
  const folded = foldName(text);
  return files.some((file) => folded.includes(foldName(shellBasename(file))));
}

/** Whether a word may name one of `files`, also by a pattern or variable. */
export function mayName(
  word: ShellToken,
  files: readonly string[],
  isCommit = false,
): boolean {
  if (tooLongToCompare(word.value)) return true;
  if (/[$`]/.test(word.value) && readWord(word)?.literal !== true) return true;
  let text = word.value.replace(/['"\\]/g, "");
  if (isCommit && COMMIT_TEXT.test(word.raw))
    text = text.replace(/[{}^#()|~]/g, " ");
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

/** `sed -i` with one plain edit of one `.md` or `.txt` file. */
function editsPlainly([option, ...rest]: readonly ShellToken[]): boolean {
  const [script, file, ...more] = rest[0]?.value === "" ? rest.slice(1) : rest;
  return (
    option?.raw === "-i" &&
    script !== undefined &&
    readWord(script)?.literal === true &&
    SED_EDIT.test(script.value) &&
    TEXT_FILE.test(file?.value ?? "") &&
    NOTE.test(file?.value ?? "") &&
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
  // As written, since a quoted word may hold several.
  const line = words.map(({ raw }) => raw).join(" ");
  if (/^(?:rm|git (?:add|rm))(?: |$)/.test(line))
    return !words.some((word) => mayName(word, []));
  if (words[0]?.raw === "sed") return editsPlainly(words.slice(1));
  const name = RUNS_SCRIPT.exec(line)?.slice(1).find(Boolean);
  if (name === undefined && !PROJECT_COMMAND.test(line)) return false;
  const script = words.find(({ raw }) => raw === name);
  const isCommit = line.startsWith("git commit");
  return !tokens.some(
    (token) => token !== script && mayName(token, files, isCommit),
  );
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
