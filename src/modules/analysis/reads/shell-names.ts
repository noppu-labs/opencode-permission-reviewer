// The names a command may set without changing what the shell runs, how it or its programs read text, or where output goes.

import type { ReadWord } from "./word-reading.ts";

/** Lower-case names that a shell uses itself, such as `path`, which is `PATH`
 *  in zsh. From the parameters zsh 5.9 has with all of its modules loaded, the
 *  zshparam, zshzle and zshcompwid manuals, and the bash manual. */
const SHELL_NAMES = new Set(
  [
    "argv cdpath fignore fpath histchars mailpath manpath module_path path",
    "pipestatus prompt psvar signals status watch",
    "aliases builtins commands dirstack functions functions_source galiases",
    "history historywords jobdirs jobstates jobtexts modules nameddirs options",
    "parameters patchars reswords saliases userdirs usergroups",
    "funcfiletrace funcsourcetrace funcstack functrace",
    "epochtime errnos keymaps killring langinfo mapfile region_highlight",
    "sysparams termcap terminfo widgets",
    "comppostfuncs compprefuncs compstate",
    "auto_resume",
  ].flatMap((names) => names.split(" ")),
);
/** The start of groups of such names, and of the settings npm reads from
 *  variables. */
const SHELL_GROUP = /^(?:dis|zcurses|zle|zsh|npm_config)_/;
/** Upper-case names that scripts use for values of their own. */
const PLAIN_UPPER = /^(?:[A-Z]|DIR|FILES?|ROOT|REPO|SRC|VERSION|VER|NAMES?)$/;
/** Settings that only change how a program prints or sorts. */
const OUTPUT_SETTING = /^(?:TZ|NO_COLOR|CLICOLOR|FORCE_COLOR)$/;
const LOCALE_SETTING = /^(?:LANG|LC_[A-Z]+)$/;
/** Locales in which a byte of a longer character is never a sign of the
 *  shell's own, as it can be in others. */
const SAFE_LOCALE = /^(?:C|POSIX|(?:C|[a-z]{2,3}_[A-Z]{2})\.UTF-?8)?$/i;

/** Whether setting `name` leaves what the shell and its programs do as it is. */
export function isPlainName(name: string): boolean {
  return /^[a-z][a-z0-9_]*$/.test(name)
    ? !SHELL_NAMES.has(name) &&
        !SHELL_GROUP.test(name) &&
        !name.endsWith("_functions")
    : PLAIN_UPPER.test(name);
}

/** Whether `name` set to `value` changes only how programs print. */
export function isOutputSetting(name: string, value: ReadWord): boolean {
  if (LOCALE_SETTING.test(name))
    return value.literal && SAFE_LOCALE.test(value.text);
  return OUTPUT_SETTING.test(name);
}
