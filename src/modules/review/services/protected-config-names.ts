// The names that count as the reviewer's global config wherever they are in a text.

import { CONFIG_DIR_SUFFIX } from "./protected-config-targets.ts";

const PROTECTED_NAMES: readonly string[] = [
  "permission-reviewer.json",
  "reviewer.js",
  CONFIG_DIR_SUFFIX,
  "XDG_CONFIG_HOME",
];
// `.config` alone, or followed by `/` and anything but a name: `.config/`,
// `.config/*`, `.config/{a,b}`, `.config/$X`. `.config/git` and `.configure`
// do not match.
const BARE_CONFIG_DIR = /\.config(?![\w.-])(?!\/\w)/;

/** What `text` names of the config, also with quotes in a name and in upper
 *  case. `directories` are the config's own, in lower case. */
export function namedIn(
  text: string,
  directories: readonly string[] = [],
): string | undefined {
  const plain = text.replace(/['"\\]/g, "").toLowerCase();
  const name = PROTECTED_NAMES.find((known) =>
    plain.includes(known.toLowerCase()),
  );
  if (name !== undefined) return `"${name}"`;
  if (BARE_CONFIG_DIR.test(plain)) return '".config"';
  return directories.some((directory) => plain.includes(directory))
    ? "the config directory"
    : undefined;
}
