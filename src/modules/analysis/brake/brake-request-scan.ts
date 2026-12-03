// The request-text scan that keeps a trusted host from being trusted: anything in the request that could send a transfer somewhere its words do not say.

const W = "[A-Za-z0-9_]";
const START = `(?<!${W})`;
const END = `(?!${W})`;
const SEPARATORS = "[^;&|\\n]*";
const HOME_NAMES = "(?:home|xdg_config_home|path)";
const TOOLS = "(?:curl|wget)";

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
  /(?:^|[\s;&|(){}`!])\.(?=[\s;&|)]|$)/,
  new RegExp(`${TOOLS}\\s*\\(\\s*\\)`, "i"),
  new RegExp(`${START}function\\s+[^\\s;&|()]*${TOOLS}`, "i"),
  new RegExp(`${START}alias${END}${SEPARATORS}${TOOLS}`, "i"),
];

/** Whether the request text could send a transfer somewhere its words do
 *  not say: proxy, certificate and config variables, a changed home or
 *  path, a variable named by an expansion or glob, any brace expansion or
 *  ANSI-C quoting, eval or source, or a curl or wget that is defined or
 *  aliased. Quotes and backslashes are dropped first, so a name split by
 *  them still reads whole; a quoted brace counts too, since a command
 *  string re-reads it. */
export function requestRedirectsTransport(text: string): boolean {
  if (text.includes("$'")) return true;
  const bare = text.replace(/['"\\]/g, "");
  return (
    mayBraceExpand(bare) || TRANSPORT_SCAN.some((pattern) => pattern.test(bare))
  );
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
