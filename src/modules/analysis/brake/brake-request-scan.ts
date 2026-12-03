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
    `${START}(?:export|declare|typeset|local|readonly|env)${END}${SEPARATORS}[$\`]`,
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
 *  path, an exported expansion, eval or source, or a curl or wget that is
 *  defined or aliased. Quotes and backslashes are dropped first, so a name
 *  split by them still reads whole. */
export function requestRedirectsTransport(text: string): boolean {
  const bare = text.replace(/['"\\]/g, "");
  return TRANSPORT_SCAN.some((pattern) => pattern.test(bare));
}
