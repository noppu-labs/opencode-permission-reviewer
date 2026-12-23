// Reads one shell word far enough to tell what the shell may turn it into: text as written, one word, or several.

import type { ShellToken } from "../shell/shell-token.ts";

export interface ReadWord {
  /** The word's text with its quotes removed. */
  text: string;
  /** Nothing in the word is expanded, so `text` is what the command gets. */
  literal: boolean;
  /** An unquoted expansion may make several words of it, or none. */
  splits: boolean;
  /** A glob or brace group may make several words of it. */
  many: boolean;
  /** The first character the command gets, when the text shows it. */
  lead?: string;
  /** The variable the word starts with (`"$f"`, `"$f/x"`). */
  variable?: string;
}

/** `${name}` with an optional default, prefix, suffix or replacement form
 *  whose text holds no quote, bracket or substitution. */
const PARAMETER =
  /^\$\{#?[A-Za-z_]\w*(?:(?::?[-+]|%%?|\/\/?|##?)(?:[^$`{}'"\\()[\]@]|\$[A-Za-z_]\w*)*)?\}/;
const WHOLE_VARIABLE = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/;
const SPECIAL = /^\$[?#0-9@*!$-]/;
/** Forms in the text of a substitution that this reader does not model. */
const UNREAD_FORM = /\$['"[]/;

interface Scan {
  raw: string;
  index: number;
  word: ReadWord;
  started: boolean;
}

function put(scan: Scan, char: string): void {
  if (!scan.started) scan.word.lead = char;
  scan.started = true;
  scan.index += 1;
}

function expand(scan: Scan, length: number, quoted: boolean): void {
  scan.started = true;
  scan.word.literal = false;
  if (!quoted) scan.word.splits = true;
  scan.index += length;
}

/** The rest of a word from a substitution on is not read: its commands are
 *  lines of their own. False when it holds a form that is not modelled. */
function substitution(scan: Scan): boolean {
  const rest = scan.raw.slice(scan.index);
  expand(scan, rest.length, false);
  if (UNREAD_FORM.test(rest)) return false;
  for (let at = rest.indexOf("${"); at !== -1; at = rest.indexOf("${", at + 2))
    if (!PARAMETER.test(rest.slice(at, at + 256))) return false;
  return true;
}

/** `$name` or `${name}`. False for `$name[…]`, a subscript that zsh
 *  evaluates. */
function wholeVariable(
  scan: Scan,
  rest: string,
  found: RegExpExecArray,
  quoted: boolean,
): boolean {
  const [text, bare, braced] = found;
  const next = rest[text.length];
  if (next === "[") return false;
  // In zsh `$name:t` is the last part of the value.
  const modified = bare !== undefined && next === ":";
  if (!scan.started && !modified) scan.word.variable = bare ?? braced ?? "";
  expand(scan, text.length, quoted);
  return true;
}

function dollar(scan: Scan, quoted: boolean): boolean {
  const rest = scan.raw.slice(scan.index);
  // The lexer ends the word at the parenthesis of an unquoted `$(`.
  if (rest.startsWith("$(") || (rest === "$" && !quoted))
    return substitution(scan);
  const whole = WHOLE_VARIABLE.exec(rest);
  if (whole !== null) return wholeVariable(scan, rest, whole, quoted);
  const other = PARAMETER.exec(rest) ?? SPECIAL.exec(rest);
  if (other !== null) {
    expand(scan, other[0].length, quoted);
    return true;
  }
  if ((quoted ? /^\$[{[]/ : /^\$['"{[(]/).test(rest)) return false;
  put(scan, "$");
  return true;
}

/** Reads one character between double quotes. */
function quotedStep(scan: Scan, char: string): boolean {
  if (char === "`") return substitution(scan);
  if (char === "$") return dollar(scan, true);
  if (char === "\\") scan.index += 1;
  put(scan, scan.raw.charAt(scan.index));
  return true;
}

function doubleQuoted(scan: Scan): boolean {
  scan.index += 1;
  while (scan.index < scan.raw.length) {
    const char = scan.raw.charAt(scan.index);
    if (char === '"') {
      scan.index += 1;
      return true;
    }
    if (!quotedStep(scan, char)) return false;
  }
  // A substitution takes the rest of the word, its closing quote included.
  return scan.word.splits;
}

function singleQuoted(scan: Scan): boolean {
  const close = scan.raw.indexOf("'", scan.index + 1);
  if (close === -1) return false;
  if (close > scan.index + 1) put(scan, scan.raw.charAt(scan.index + 1));
  scan.index = close + 1;
  return true;
}

function escaped(scan: Scan): void {
  const next = scan.raw.charAt(scan.index + 1);
  scan.index += 1;
  if (next === "\n") scan.index += 1;
  else put(scan, next);
}

/** A glob or brace group: the words it gives start with the text before it. */
function pattern(scan: Scan): void {
  scan.word.literal = false;
  scan.word.many = true;
  scan.started = true;
  scan.index += 1;
}

function step(scan: Scan): boolean {
  const char = scan.raw.charAt(scan.index);
  if (char === "'") return singleQuoted(scan);
  if (char === '"') return doubleQuoted(scan);
  if (char === "`") return substitution(scan);
  if (char === "$") return dollar(scan, false);
  if (char === "\\") escaped(scan);
  else if (scan.raw.startsWith("{}", scan.index)) {
    put(scan, char);
    scan.index += 1;
  } else if (/[*?[{]/.test(char)) pattern(scan);
  else put(scan, char);
  return true;
}

/** The name of a test command, not a glob. */
const TEST_COMMAND = /^\[\[?$/;

/** Undefined when the word holds a form that is not modelled, such as
 *  `$'…'`, `${x@P}` or `$x[…]`. */
export function readWord(token: ShellToken): ReadWord | undefined {
  const scan: Scan = {
    raw: token.raw,
    index: 0,
    started: false,
    word: { text: token.value, literal: true, splits: false, many: false },
  };
  if (TEST_COMMAND.test(token.raw)) return { ...scan.word, lead: "[" };
  while (scan.index < scan.raw.length) if (!step(scan)) return undefined;
  return scan.word;
}
