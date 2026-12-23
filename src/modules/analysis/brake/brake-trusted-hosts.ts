// Whether a credential-carrying curl or wget goes only to a trusted host: the command's own words and the wrappers that ran it.

import { normalizeHostPattern } from "../../../kernel/emergency-brake-settings.ts";
import { type ShellToken, tokenCharIsQuoted } from "../shell/shell-token.ts";
import type { PeeledHead } from "../walk/walk-sink.ts";
import {
  SECRET_EXPORT_TARGETS,
  TRANSFER_OPTIONS,
} from "./brake-transfer-options.ts";
import { type ParsedTransfer, parseTransfer } from "./brake-transfer-parser.ts";

type TransferTool = keyof typeof TRANSFER_OPTIONS;

const TOOL_DIRECTORIES = [
  "",
  "/usr/bin/",
  "/bin/",
  "/usr/local/bin/",
  "/opt/homebrew/bin/",
];

/** Characters besides `$` and backtick that, unquoted, expand a word or
 *  split it into more words. */
const UNQUOTED_EXPANSIONS = new Set(["*", "?", "[", "{", "<", ">", "(", ")"]);
const VARIABLE_NAME = /[A-Za-z_][A-Za-z0-9_]*/y;
const OPERAND_FORBIDDEN = /[$`{}[\]\\]/;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
const URL_PARTS = /^https?:\/\/([^/?#]*)/i;
const AUTHORITY = /^([a-z0-9.-]+)(?::\d+)?$/i;
const FORWARDED_HEADER = /^(?:authorization|cookie):/i;

/** Wrappers that only run the next word, written with no option of their
 *  own, and the shells that run a lone `-c` string. */
const PLAIN_WRAPPERS = new Set(["sudo", "command", "exec", "nohup"]);
const PLAIN_SHELLS = new Set(["sh", "bash", "zsh", "dash"]);

/** Whether `host` (normalized) is one of `patterns` or, for a `*.d`
 *  pattern, a subdomain of `d` with at least one more label. */
export function hostMatches(
  host: string,
  patterns: readonly string[],
): boolean {
  return patterns.some((pattern) => {
    if (pattern === host) return true;
    if (!pattern.startsWith("*.")) return false;
    const suffix = pattern.slice(1);
    return host.length > suffix.length && host.endsWith(suffix);
  });
}

/** Whether every command the walk resolved for one segment ran the next one
 *  plainly: an option-less sudo, command, exec or nohup, or a shell with a
 *  lone `-c` string, and nothing on the far side of an ssh. No heads is
 *  not plain. */
export function plainlyRun(heads: readonly PeeledHead[]): boolean {
  if (heads.length === 0) return false;
  return heads.every((peeled, index) => {
    if (peeled.remote) return false;
    if (peeled.head === "curl" || peeled.head === "wget") return true;
    if (PLAIN_WRAPPERS.has(peeled.head)) {
      const next = heads[index + 1];
      return next?.tokens === peeled.tokens && next.index === peeled.index + 1;
    }
    if (PLAIN_SHELLS.has(peeled.head))
      return (
        peeled.tokens.length === peeled.index + 3 &&
        peeled.tokens[peeled.index + 1]?.value === "-c"
      );
    return false;
  });
}

function transferTool(word: string): TransferTool | undefined {
  for (const tool of ["curl", "wget"] as const)
    if (TOOL_DIRECTORIES.some((directory) => word === directory + tool))
      return tool;
}

/** Whether a word can expand to anything but plain variable values: a
 *  backtick, an unquoted `$` or expansion character, or a quoted `$` that
 *  is not `$NAME` or `${NAME}` (arithmetic, substitutions and `${…}`
 *  operators all run code the brake never sees). */
function hasUnsafeExpansion(token: ShellToken): boolean {
  const { value } = token;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] ?? "";
    if (char === "`") return true;
    const quoted = tokenCharIsQuoted(token, index);
    if (char === "$" && (!quoted || !plainVariableAt(value, index + 1)))
      return true;
    if (!quoted && UNQUOTED_EXPANSIONS.has(char)) return true;
  }
  return false;
}

/** Whether `value` at `start` reads `NAME` not followed by `[`, or
 *  `{NAME}`. */
function plainVariableAt(value: string, start: number): boolean {
  VARIABLE_NAME.lastIndex = start;
  const braced = value[start] === "{";
  if (braced) VARIABLE_NAME.lastIndex = start + 1;
  const name = VARIABLE_NAME.exec(value);
  if (name === null) return false;
  const after = value[VARIABLE_NAME.lastIndex];
  return braced ? after === "}" : after !== "[";
}

/** An `http` or `https` URL whose authority is a plain host and optional
 *  port, and whose host is one of `patterns`. */
function isTrustedUrl(operand: string, patterns: readonly string[]): boolean {
  if (!PRINTABLE_ASCII.test(operand) || OPERAND_FORBIDDEN.test(operand))
    return false;
  const authority = URL_PARTS.exec(operand)?.[1];
  const host =
    authority === undefined ? undefined : AUTHORITY.exec(authority)?.[1];
  const normalized =
    host === undefined ? undefined : normalizeHostPattern(host);
  return (
    normalized !== undefined &&
    !normalized.startsWith("*") &&
    hostMatches(normalized, patterns)
  );
}

/** wget re-sends custom headers to a redirect's host, so it must not
 *  follow one: every `--max-redirect` it is given is `0`. */
function wgetStaysPut(parsed: ParsedTransfer): boolean {
  const limits = parsed.options.filter(({ option }) =>
    option.long.includes("max-redirect"),
  );
  return limits.length > 0 && limits.every(({ value }) => value === "0");
}

/** A curl that follows redirects drops only the Authorization and Cookie
 *  headers and the user option on the way to another host: every word that
 *  names a secret must sit in one of those. The cookie option is not one of
 *  them: libcurl keeps `CURLOPT_COOKIE` on a redirect to another host. */
function curlRedirectsSafely(
  command: readonly ShellToken[],
  parsed: ParsedTransfer,
): boolean {
  if (!parsed.options.some(({ option }) => option.long.includes("location")))
    return true;
  return command.every((token, index) => {
    if (index === 0) return true;
    if (!SECRET_EXPORT_TARGETS.some((pattern) => pattern.test(token.value)))
      return true;
    return parsed.options.some(
      ({ option, value, word }) =>
        word === index &&
        (option.long.includes("user") ||
          (option.long.includes("header") && FORWARDED_HEADER.test(value))),
    );
  });
}

/** Whether `command` is a curl or wget with known options only and no URL. */
export function hasNoUrl(command: readonly ShellToken[]): boolean {
  const tool = transferTool(command[0]?.value ?? "");
  if (tool === undefined) return false;
  return parseTransfer(command, TRANSFER_OPTIONS[tool])?.operands.length === 0;
}

/** Whether `command` is a curl or wget that can only reach hosts in
 *  `patterns`: known options only, every operand a trusted URL, no
 *  unquoted expansion, and redirects that cannot carry a secret away. */
export function trustedTransfer(
  command: readonly ShellToken[],
  patterns: readonly string[],
): boolean {
  const tool = transferTool(command[0]?.value ?? "");
  if (tool === undefined || command.some(hasUnsafeExpansion)) return false;
  const parsed = parseTransfer(command, TRANSFER_OPTIONS[tool]);
  if (parsed === undefined || parsed.operands.length === 0) return false;
  if (!parsed.operands.every((operand) => isTrustedUrl(operand, patterns)))
    return false;
  return tool === "wget"
    ? wgetStaysPut(parsed)
    : curlRedirectsSafely(command, parsed);
}
