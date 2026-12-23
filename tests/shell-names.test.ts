import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  isOutputSetting,
  isPlainName,
} from "../src/modules/analysis/reads/shell-names.ts";
import { readWord } from "../src/modules/analysis/reads/word-reading.ts";

// Prints the parameters of a zsh that has all of its modules loaded, except
// two: one holds only examples, the other has none and prints a profile.
const LIST = `
for file in \${module_path[1]}/**/*.so; do
  module=\${\${file#\${module_path[1]}/}%.so}
  case $module in
    zsh/example|zsh/zprof) ;;
    *) zmodload $module 2>/dev/null ;;
  esac
done
unset file module
print -l \${(k)parameters}`;

const listed = spawnSync("zsh", ["-f", "-c", LIST], {
  encoding: "utf8",
  env: { PATH: process.env.PATH ?? "" },
});
const names = listed.status === 0 ? listed.stdout.trim().split("\n") : [];

describe("names of the shell itself", () => {
  test.skipIf(names.length === 0)(
    "include all that the installed zsh has",
    () => {
      expect(names).toContain("histchars");
      expect(names.filter((name) => isPlainName(name))).toEqual([]);
    },
  );

  test.each([
    "histchars",
    "path",
    "fpath",
    "module_path",
    "dis_aliases",
    "chpwd_functions",
    "zsh_eval_context",
    "zle_highlight",
    "killring",
    "auto_resume",
    "npm_config_cache",
    "HISTCHARS",
    "IFS",
    "PATH",
    "PS4",
    "NULLCMD",
    "BASH_ENV",
    "GIT_PAGER",
    "Path",
    "_x",
  ])("%s is one", (name) => expect(isPlainName(name)).toBe(false));

  test.each(["f", "file", "x1", "my_path", "V", "DIR", "VERSION", "zone"])(
    "%s is not one",
    (name) => expect(isPlainName(name)).toBe(true),
  );
});

test.each([
  ["LC_ALL", "C", true],
  ["LC_ALL", "", true],
  ["LANG", "en_US.UTF-8", true],
  ["LC_CTYPE", "C.utf8", true],
  ["LC_ALL", "ja_JP.SJIS", false],
  ["LANG", "en_US", false],
  ["LC_ALL", "$x", false],
  ["LANGUAGE", "de", false],
  ["TZ", "UTC", true],
])("%s=%s only changes how programs print: %p", (name, raw, expected) => {
  const value = readWord({ raw, value: raw });
  expect(value !== undefined && isOutputSetting(name, value)).toBe(expected);
});
