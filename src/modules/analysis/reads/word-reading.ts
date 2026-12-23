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
  /** The variable the word starts with (`"$f"`, `"$f/x"`). Left out when what
   *  follows it could be an option by itself, as in `"$f-o"` and `"$f$g"`: the
   *  variable may be empty. */
  variable?: string | undefined;
}

/** `${name}` with an optional default, prefix, suffix or replacement form
 *  whose text holds no quote, bracket or substitution. */
const PARAMETER =
  /^\$\{#?[A-Za-z_]\w*(?:(?::?[-+]|%%?|\/\/?|##?)(?:[^$`{}'"\\()[\]@]|\$[A-Za-z_])*)?\}/;
const WHOLE_VARIABLE = /^\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/;
const SPECIAL = /^\$[?#0-9@*!$-]/;
/** A `$` that stands for itself. */
const PLAIN_DOLLAR = /^\$(?:$|[\s"/|.,:;)%&])/;

interface Scan {
  raw: string;
  index: number;
  word: ReadWord;
  started: boolean;
  /** The text read so far is only a variable. */
  afterVariable: boolean;
}

/** Notes that the word goes on. `char` is what comes next, or undefined when
 *  the text does not show it. */
function goOn(scan: Scan, char?: string): void {
  if (scan.afterVariable && (char === undefined || char === "-"))
    scan.word.variable = undefined;
  scan.afterVariable = false;
}

function put(scan: Scan, char: string): void {
  if (!scan.started) scan.word.lead = char;
  goOn(scan, char);
  scan.started = true;
  scan.index += 1;
}

function expand(scan: Scan, length: number, quoted: boolean): void {
  goOn(scan);
  scan.started = true;
  scan.word.literal = false;
  if (!quoted) scan.word.splits = true;
  scan.index += length;
}

/** The length of the parameter at the start of `rest`, or 0. In zsh a `[`
 *  after one is a subscript, which it evaluates, and `$#x` is a length. */
function parameterLength(rest: string): number {
  const found =
    WHOLE_VARIABLE.exec(rest) ?? PARAMETER.exec(rest) ?? SPECIAL.exec(rest);
  if (found === null) return 0;
  const next = rest.charAt(found[0].length);
  if (next === "[" || (found[0] === "$#" && /[\w{]/.test(next))) return 0;
  return found[0].length;
}

/** `$(…)` but not `$((…))`, a parameter, or a plain `$`. */
function isModelledDollar(rest: string): boolean {
  if (rest.startsWith("$(")) return !rest.startsWith("$((");
  if (rest.startsWith('$"')) return false;
  return parameterLength(rest) > 0 || PLAIN_DOLLAR.test(rest);
}

/** The rest of a word from a substitution on is not read: its commands are
 *  lines of their own. False when it holds a form that is not modelled. */
function substitution(scan: Scan): boolean {
  const rest = scan.raw.slice(scan.index);
  expand(scan, rest.length, false);
  for (let at = rest.indexOf("$"); at !== -1; at = rest.indexOf("$", at + 1))
    if (!isModelledDollar(rest.slice(at, at + 256))) return false;
  return true;
}

/** Notes the variable of `$name` or `${name}` at the start of a word. */
function noteVariable(scan: Scan, rest: string): void {
  const found = WHOLE_VARIABLE.exec(rest);
  if (found === null) return;
  const [text, bare, braced] = found;
  // In zsh `$name:t` is the last part of the value.
  const modified = bare !== undefined && rest[text.length] === ":";
  if (modified) return;
  scan.word.variable = bare ?? braced ?? "";
  scan.afterVariable = true;
}

function dollar(scan: Scan, quoted: boolean): boolean {
  const rest = scan.raw.slice(scan.index);
  // The lexer ends the word at the parenthesis of an unquoted `$(`.
  if (rest.startsWith("$(") || (rest === "$" && !quoted))
    return substitution(scan);
  const length = parameterLength(rest);
  if (length > 0) {
    const isFirst = !scan.started;
    expand(scan, length, quoted);
    if (isFirst) noteVariable(scan, rest);
    return true;
  }
  if (!PLAIN_DOLLAR.test(rest) || (!quoted && rest.startsWith('$"')))
    return false;
  put(scan, "$");
  return true;
}

function quotedStep(scan: Scan, char: string): boolean {
  if (char === "`") return substitution(scan);
  if (char === "$") return dollar(scan, true);
  if (char === "\\") scan.index += 1;
  put(scan, scan.raw.charAt(scan.index));
  return true;
}

function readDoubleQuoted(scan: Scan): boolean {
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

function readSingleQuoted(scan: Scan): boolean {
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
  goOn(scan);
  scan.word.literal = false;
  scan.word.many = true;
  scan.started = true;
  scan.index += 1;
}

/** `{}` stands for itself unless a brace group goes on after it. */
const EMPTY_BRACES = /^\{\}[^},]*$/;

function step(scan: Scan): boolean {
  const char = scan.raw.charAt(scan.index);
  if (char === "'") return readSingleQuoted(scan);
  if (char === '"') return readDoubleQuoted(scan);
  if (char === "`") return substitution(scan);
  if (char === "$") return dollar(scan, false);
  if (char === "\\") escaped(scan);
  else if (EMPTY_BRACES.test(scan.raw.slice(scan.index))) {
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
    afterVariable: false,
    word: { text: token.value, literal: true, splits: false, many: false },
  };
  if (TEST_COMMAND.test(token.raw)) return { ...scan.word, lead: "[" };
  while (scan.index < scan.raw.length) if (!step(scan)) return undefined;
  return scan.word;
}
