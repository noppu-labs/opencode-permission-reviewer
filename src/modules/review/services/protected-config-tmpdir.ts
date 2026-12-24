// The folder that `$TMPDIR` stands for in a command, when the text shows that nothing in it changes the variable.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { withoutTrailingSlashes } from "../../../utils/trailing-slashes.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { hasPlainForms } from "../../analysis/reads/text-forms.ts";
import { readWord } from "../../analysis/reads/word-reading.ts";
import { normalizeShellRedirections } from "../../analysis/shell/shell-redirections.ts";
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

function leavesVariables({ tokens, endedBy }: ShellSegment): boolean {
  const words = normalizeShellRedirections(tokens).tokens.map(({ raw }) => raw);
  if (words.length === 0) return true;
  // A function, a list of values, or a pattern that can hold a command.
  if (endedBy === "(") return false;
  if (words[0] === "time") words.shift();
  const name = words.find((word) => !SETTING.test(word)) ?? "";
  return LEAVES_VARIABLES.has(name) || PROGRAM_PATH.test(name);
}

/** Whether another program may expand the variable in `token` itself. */
const isPassedOn = (token: ShellToken): boolean =>
  token.raw.includes("TMPDIR") &&
  (readWord(token)?.literal === true || /['\\]/.test(token.raw));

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
