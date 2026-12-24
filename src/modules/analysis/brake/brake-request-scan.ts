// The request-text scan that keeps a trusted host from being trusted: anything in the request that could send a transfer somewhere its words do not say.

const W = "[A-Za-z0-9_]";
const START = `(?<!${W})`;
const END = `(?!${W})`;
const SEPARATORS = "[^;&|\\n]*";
const HOME_NAMES = "(?:home|xdg_config_home|path)";
const TOOLS = "(?:curl|wget)";

/** A `.` with nothing but blanks and operators around it. */
const LONE_DOT = /(?:^|[\s;&|(){}`!])\.(?=[\s;&|)]|$)/;

/** A function or alias definition, or a setting of the comment sign, in text
 *  without quotes. */
const DEFINITION =
  /\(\s*\)|\b(?:function|alias|autoload)\b|functions|aliases|ALIASES|histchars|HISTCHARS/;
/** A word that goes on over a line break. */
const JOINED_WORD = /\S\\\n|\\\r/;
/** A `$[`, or a `${` that is more than a `${NAME}`. */
const OTHER_EXPANSION = /\$\[|\$\{(?!\w+\})/;
/** A `#` at the start of the text or after a blank, an operator, a quote or a
 *  backslash, with the rest of its line. */
const HASH_TAIL = /(?:^|[\s;&|()<>`'"\\])(#[^\n]*)/g;
const QUOTE_OR_PAREN = /['"`()]/;

const TRANSPORT_SCAN: readonly RegExp[] = [
  new RegExp(
    `${START}(?:http_proxy|https_proxy|all_proxy|ftp_proxy|no_proxy|socks_proxy|curl_home|curl_ca_bundle|ssl_cert_file|ssl_cert_dir|wgetrc|system_wgetrc|_?curlrc|bash_env|hostaliases|ld_preload|ld_library_path|dyld_${W}*)${END}`,
    "i",
  ),
  /\/etc\/hosts/i,
  new RegExp(`${START}${HOME_NAMES}[+:]*=`, "i"),
  new RegExp(
    `${START}(?:export|declare|typeset|local|readonly|read|unset|printf|getopts|mapfile|readarray)${END}${SEPARATORS}${START}${HOME_NAMES}${END}`,
    "i",
  ),
  new RegExp(`${START}(?:for|select)\\s+${HOME_NAMES}${END}`, "i"),
  new RegExp(
    `${START}(?:export|declare|typeset|local|readonly|env|read|printf|getopts|mapfile|readarray)${END}${SEPARATORS}[$\`*?[]`,
    "i",
  ),
  new RegExp(`${START}(?:eval|source|hash|enable|trap)${END}`, "i"),
  new RegExp(`${TOOLS}\\s*\\(\\s*\\)`, "i"),
  new RegExp(`${START}function\\s+[^\\s;&|()]*${TOOLS}`, "i"),
  new RegExp(`${START}alias${END}${SEPARATORS}${TOOLS}`, "i"),
];

/** Whether the request text could send a transfer somewhere its words do
 *  not say: proxy, certificate and config variables, a changed home or
 *  path, a variable named by an expansion or glob, ANSI-C quoting, eval or
 *  source, or a curl or wget that is defined or aliased. Quotes and
 *  backslashes are dropped first, so a name split by them still reads
 *  whole. The transport pass judges `dotOrBrace` on the parsed words. */
export function requestRedirectsTransport(text: string): boolean {
  if (text.includes("$'")) return true;
  const bare = withoutQuotes(text);
  return TRANSPORT_SCAN.some((pattern) => pattern.test(bare));
}

/** Whether the request text holds a lone `.`, which may run a file in this
 *  shell, or the shape of a brace expansion. A quoted brace counts too, since
 *  a command string re-reads it. */
export function dotOrBrace(text: string): boolean {
  const bare = withoutQuotes(text);
  return mayBraceExpand(bare) || LONE_DOT.test(bare);
}

/** Whether `text`, a word or a comment, holds a lone `.`. */
export function holdsLoneDot(text: string): boolean {
  return LONE_DOT.test(withoutQuotes(text));
}

export function withoutQuotes(text: string): string {
  return text.replace(/['"\\]/g, "");
}

/** A `{`, then a `,` or `..`, then a `}`, however far apart: every brace
 *  expansion, nested or holding quoted spaces, has that shape. */
function mayBraceExpand(text: string): boolean {
  const open = text.indexOf("{");
  if (open === -1) return false;
  const comma = text.indexOf(",", open);
  const range = text.indexOf("..", open);
  const separator = Math.min(
    comma === -1 ? Infinity : comma,
    range === -1 ? Infinity : range,
  );
  return separator !== Infinity && text.lastIndexOf("}") > separator;
}

/** Whether `text`, a word or a comment, holds a brace or a lone `.`. */
export function holdsDotOrBrace(text: string): boolean {
  return text.includes("{") || holdsLoneDot(text);
}

/** Whether the request text may define a function or alias, or set the comment
 *  sign. */
export function definesCommand(text: string): boolean {
  return DEFINITION.test(withoutQuotes(text));
}

/** Whether the request text holds a form that leaves every lone `.` and brace
 *  in it unclear: a definition, a word that goes on over a line break, a `$[`
 *  or a `${` that is more than a `${NAME}`, an array, a heredoc or
 *  here-string, or a `#` with a lone `.`, a brace, a quote, a backtick or a
 *  parenthesis after it on its line. */
export function leavesWordsOpen(text: string): boolean {
  return (
    definesCommand(text) ||
    JOINED_WORD.test(text) ||
    OTHER_EXPANSION.test(text) ||
    text.includes("=(") ||
    text.includes("<<") ||
    [...text.matchAll(HASH_TAIL)].some(
      ([, tail = ""]) => QUOTE_OR_PAREN.test(tail) || holdsDotOrBrace(tail),
    )
  );
}
