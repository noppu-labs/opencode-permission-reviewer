// The folder that `$TMPDIR` stands for in a command, when the text shows that nothing in it changes the variable.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { withoutTrailingSlashes } from "../../../utils/trailing-slashes.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { hasPlainForms } from "../../analysis/reads/text-forms.ts";
import { redirectionsIn } from "../../analysis/shell/shell-redirection-operators.ts";
import {
  normalizeShellRedirections,
  type ShellRedirection,
} from "../../analysis/shell/shell-redirections.ts";
import type {
  ShellSegment,
  ShellToken,
} from "../../analysis/shell/shell-token.ts";
import type { BareCommand } from "./protected-config-bodies.ts";

const PLAIN_FOLDER = /^\/[\w@%+:,./-]*$/;
/** Quotes and backslashes; one after a `$` makes a text of what follows. */
const QUOTES = /(?<!\$)['"\\]/g;
const PATH_USE = /\$(?:TMPDIR|\{TMPDIR\})(?=\/|\s|$)/g;
const OTHER_USE = /[$`]|TMPDIR/;
/** Programs, each with its own copy of the variables, and four commands of the
 *  shell that set no variable a word can choose. A command that is not here may
 *  change the variable, or how the shell reads a later line. */
const LEAVES_VARIABLES = new Set(
  [
    "cd echo pwd true",
    "cat head tail wc ls stat du df cut tr sort uniq nl diff cmp comm file",
    "grep egrep fgrep rg fd find jq sed awk tee tree date sleep pgrep",
    "basename dirname realpath readlink md5 shasum sha256sum",
    "cp mv rm mkdir rmdir ln touch chmod rsync tar zip unzip gzip gunzip",
    "git gh curl make bun bunx node npm npx pnpm yarn tsc biome",
    "python python3 uv uvx pytest ruff go cargo",
  ].flatMap((names) => names.split(" ")),
);
/** A program named by its path. */
const PROGRAM_PATH = /^[\w.~@/-]*\/[\w.@-]+$/;
/** A variable for the one command that follows it. */
const SETTING = /^[A-Z_]+=/;
/** No pattern, group or escape outside quotes. */
const PLAIN_WORD =
  /^(?:[\w@%+=:,./~-]|\$TMPDIR|\$\{TMPDIR\}|'[^']*'|"[^"]*")+$/;
const PLAIN_TARGET = /^(?:\$TMPDIR|\$\{TMPDIR\})?[\w@%+=:,./~-]+$/;
/** Here-documents are known at this point, see `BareCommand`. */
const PLAIN_OPERATOR = /^(?:2?>>?|<|&>|<<-?)$/;
const MARK = /^<HEREDOC:sha256:[a-f0-9]{12}>$/;

const isPlainRedirection = (one: ShellRedirection): boolean =>
  one.operator === "2>&"
    ? one.target === "1" && !one.quoted
    : PLAIN_OPERATOR.test(one.operator) &&
      PLAIN_TARGET.test(one.target) &&
      !one.quoted;

/** Whether a command is known, in a form that all shells read alike. */
function leavesVariables({ tokens, endedBy }: ShellSegment): boolean {
  // A function, a list of values, or a pattern that can hold a command.
  if (endedBy === "(" && tokens.length > 0) return false;
  const read = normalizeShellRedirections(tokens);
  const operators = tokens
    .filter(({ value }) => !MARK.test(value))
    .flatMap(redirectionsIn);
  // One without a target is left out of the list, so the counts differ.
  if (operators.length !== read.redirections.length) return false;
  if (!read.redirections.every(isPlainRedirection)) return false;
  const words = read.tokens.map(({ raw }) => raw);
  if (words.length === 0) return true;
  if (words[0] === "time") words.shift();
  const name = words.find((word) => !SETTING.test(word)) ?? "";
  return (
    words.every((word) => PLAIN_WORD.test(word)) &&
    (LEAVES_VARIABLES.has(name) || PROGRAM_PATH.test(name))
  );
}

/** Whether another program may expand the variable in `token` itself. */
const isPassedOn = ({ raw }: ShellToken): boolean =>
  raw.includes("TMPDIR") && /['\\]/.test(raw);

/** The process's TMPDIR without trailing slashes, when it is a plain full path
 *  and every command of the request is known to leave the variable as it is.
 *  `bare` is the command without its here-documents; with one that is not left
 *  out, the value is not used. */
export function temporaryFolder(
  { metadata: { command }, patterns, always }: PermissionRequest,
  parsed: ParsedCommand | undefined,
  bare: BareCommand | undefined,
): string | undefined {
  const value = withoutTrailingSlashes(process.env.TMPDIR ?? ""); // NOSONAR(S5443) only a path string to compare a command's words with; no file is created or used here
  if (!PLAIN_FOLDER.test(value) || typeof command !== "string") return;
  if (parsed === undefined || parsed.analysisTruncated) return;
  const text = bare?.text ?? command;
  const isShown =
    hasPlainForms(text) &&
    !OTHER_USE.test(text.replace(QUOTES, "").replace(PATH_USE, "")) &&
    [...patterns, ...always].every((other) => command.includes(other)) &&
    parsed.segments.every(leavesVariables) &&
    !parsed.segments.some(({ tokens }) => tokens.some(isPassedOn));
  return isShown ? value : undefined;
}
