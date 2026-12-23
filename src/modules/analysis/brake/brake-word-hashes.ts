// The texts in which a `#` right after a substitution or an array is part of the word, as the shells read it.

/** Between the `)` and the `#` a command may have quotes, backslashes and
 *  line continuations. In `$'…'` a command string may write either one as an
 *  escape; an escaped `(` is not found. */
const JOINS: string = String.raw`(?:\\\n|["'\\])*`;
const CLOSE: string = String.raw`(?:\)|\\(?:x29|0?51|[uU]0{0,6}29))`;
const HASH: string = String.raw`(?:#|\\(?:x23|0?43|[uU]0{0,6}23))`;

/** The parentheses of a command and what starts a comment. Quoted ones that
 *  stand alone (`')'`) and the `)` of a `case` pattern after `in`, `;;` or
 *  `;;&` pair with nothing. A pattern in quotes with a blank is not found. */
const MARKS = new RegExp(
  [
    String.raw`(?<![^\s=(])(?<quote>\\?["'])[()]+\k<quote>(?!${HASH})`,
    String.raw`\b(?<caseWord>case)(?=\s)`,
    String.raw`(?:\b(?<caseIn>in)|(?<caseNext>;;&?))\s+(?!esac\b)[^\s()|]+(?:\s*\|\s*[^\s()|]+){0,50}(?=\))`,
    String.raw`(?<comment>(?<![^\s;&|(](?:\\\n)?)#)`,
    String.raw`(?<open>\()`,
    `(?<close>${CLOSE})(?:${JOINS}(?<hash>${HASH}))?`,
  ].join("|"),
  "g",
);

/** Stands for the `#`: a character that means nothing to a shell there. */
const WORD_CHARACTER = "%";

/**
 * `command` with each `#` that goes on with a word after a `)` replaced by a
 * plain character: once as bash reads it, and once as zsh does, where a `#`
 * after an array starts a comment. Leaves out a text equal to `command`.
 *
 * The parentheses are paired by counting, without the quotes around them. A
 * `#` whose `(` is not found counts as part of the word.
 */
export function wordHashTexts(command: string): string[] {
  const texts = new Set([
    replaceWordHashes(command, "$<>="),
    replaceWordHashes(command, "$<>"),
  ]);
  texts.delete(command);
  return [...texts];
}

interface MarkScan {
  command: string;
  /** The characters before a `(` whose `)` does not end the word. */
  signs: string;
  /** For each open parenthesis, whether the word goes on after its `)`. */
  inWord: boolean[];
  /** The end of the last comment. No parenthesis in a comment is paired. */
  commentEnd: number;
  /** The `case` words whose `in` was not read yet. */
  openCases: number;
  /** Where the `)` of the last `case` pattern is. */
  patternEnd: number;
}

function replaceWordHashes(command: string, signs: string): string {
  const scan: MarkScan = {
    command,
    signs,
    inWord: [],
    commentEnd: 0,
    openCases: 0,
    patternEnd: -1,
  };
  let copied = 0;
  let text = "";
  for (const mark of command.matchAll(MARKS)) {
    const hash = mark.groups?.hash;
    if (!takeMark(scan, mark) || hash === undefined) continue;
    const after = mark.index + mark[0].length;
    text += command.slice(copied, after - hash.length) + WORD_CHARACTER;
    copied = after;
  }
  return text + command.slice(copied);
}

/** Takes in one mark. Whether it is a `)` that the word goes on after. Every
 *  `)` in a comment counts as one, as the comment's `#` may be quoted text. */
function takeMark(scan: MarkScan, mark: RegExpExecArray): boolean {
  const { open, close, hash, comment } = mark.groups ?? {};
  const end = mark.index + mark[0].length;
  const inComment = mark.index < scan.commentEnd;
  if (inComment && end <= scan.commentEnd) return close !== undefined;
  if (!inComment) readCase(scan, mark);
  if (open !== undefined) scan.inWord.push(goesOnAfter(scan, mark.index));
  const goesOn =
    !inComment &&
    close !== undefined &&
    mark.index !== scan.patternEnd &&
    (scan.inWord.pop() ?? true);
  if (!goesOn && (hash ?? comment) !== undefined)
    scan.commentEnd = lineEnd(scan.command, end);
  return goesOn;
}

/** Notes a `case`, and where the pattern after its `in` or a `;;` ends. */
function readCase(scan: MarkScan, mark: RegExpExecArray): void {
  const { caseWord, caseIn, caseNext } = mark.groups ?? {};
  if (caseWord !== undefined) scan.openCases += 1;
  const starts = caseIn !== undefined && scan.openCases > 0;
  if (starts) scan.openCases -= 1;
  if (starts || caseNext !== undefined)
    scan.patternEnd = mark.index + mark[0].length;
}

/** Whether the word goes on after the `)` of the `(` at `index`: when one of
 *  `signs` comes before it, past quotes, backslashes and line continuations.
 *  A `(` that is only text, as in `"foo("`, keeps the state around it. The
 *  `()` of a function header does not. */
function goesOnAfter(scan: MarkScan, index: number): boolean {
  const { command, signs, inWord } = scan;
  let at = index - 1;
  while (at >= 0 && isJoin(command, at)) at -= 1;
  if (at >= 0 && signs.includes(command.charAt(at))) return true;
  if (command[index + 1] === ")") return false;
  return !opensGroup(command, index) && (inWord.at(-1) ?? false);
}

/** Whether a `(` at `index` may open a subshell, a `case` pattern or an array. */
function opensGroup(command: string, index: number): boolean {
  return index === 0 || /[\s;|&(=!{`]/.test(command.charAt(index - 1));
}

function isJoin(command: string, at: number): boolean {
  const c = command.charAt(at);
  return `"'\\`.includes(c) || (c === "\n" && command[at - 1] === "\\");
}

function lineEnd(command: string, from: number): number {
  const newline = command.indexOf("\n", from);
  return newline < 0 ? command.length : newline;
}
