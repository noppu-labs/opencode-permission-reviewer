// What the text of a command shows about the variables it sets, and which names it may set.

import { type ReadWord, readWord } from "./word-reading.ts";

/** Names that zsh ties to its own state, such as `path`, which is `PATH`. */
const ZSH_NAMES = new Set([
  ..."aliases argv builtins cdpath commands compstate dirstack errnos".split(
    " ",
  ),
  ..."fignore fpath funcstack functions galiases history historywords".split(
    " ",
  ),
  ..."jobdirs jobstates jobtexts keymaps killring langinfo mailpath".split(" "),
  ..."manpath mapfile module_path modules nameddirs options parameters".split(
    " ",
  ),
  ..."patchars path pipestatus prompt psvar region_highlight reswords".split(
    " ",
  ),
  ..."saliases signals status sysparams termcap terminfo userdirs".split(" "),
  ..."usergroups watch widgets".split(" "),
]);
/** Upper-case names that no program reads. */
const PLAIN_UPPER = /^(?:[A-Z]|DIR|FILES?|ROOT|REPO|SRC|VERSION|VER|NAMES?)$/;
/** Settings that only change how a program prints or sorts. */
const OUTPUT_SETTING =
  /^(?:LANG|LC_[A-Z]+|TZ|NO_COLOR|CLICOLOR|FORCE_COLOR|COLUMNS)$/;
/** Variables that hold a full path in every session. */
const HOLDS_A_PATH = new Set(["HOME", "PWD"]);
const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=/;
const MAX_DEPTH = 5;

/** Whether setting `name` leaves what the shell and its programs do as it is. */
export function isPlainName(name: string): boolean {
  if (/^[a-z][a-z0-9_]*$/.test(name))
    return !ZSH_NAMES.has(name) && !/^dis_|_functions$/.test(name);
  return PLAIN_UPPER.test(name);
}

export function isOutputSetting(name: string): boolean {
  return OUTPUT_SETTING.test(name);
}

export interface Assignment {
  name: string;
  value: ReadWord;
}

/** The assignment `raw` is, if it is one. */
export function assignmentIn(raw: string): Assignment | undefined {
  const found = ASSIGNMENT.exec(raw);
  if (found?.[1] === undefined) return undefined;
  const rest = raw.slice(found[0].length);
  const value = readWord({ raw: rest, value: rest });
  return value === undefined ? undefined : { name: found[1], value };
}

/** Each variable the command sets, with every value it may get; undefined
 *  stands for one the text does not show. */
export class Variables {
  readonly #values = new Map<string, (ReadWord | undefined)[]>();

  add(name: string, value: ReadWord | undefined): void {
    const values = this.#values.get(name);
    if (values === undefined) this.#values.set(name, [value]);
    else values.push(value);
  }

  /** Whether the command gets `word` as one word, or as several words, that
   *  cannot start with `-`. */
  isOperand(word: ReadWord, depth = 0): boolean {
    if (word.literal) return word.text !== "" && !word.text.startsWith("-");
    if (word.splits || depth > MAX_DEPTH) return false;
    if (word.lead !== undefined) return word.lead !== "-";
    if (word.variable === undefined) return false;
    const values = this.#values.get(word.variable);
    if (values === undefined) return HOLDS_A_PATH.has(word.variable);
    return values.every(
      (value) => value !== undefined && this.isOperand(value, depth + 1),
    );
  }
}
