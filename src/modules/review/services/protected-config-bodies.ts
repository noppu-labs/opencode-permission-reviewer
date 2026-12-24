// The here-documents of a command that no shell reads: text for a file, and the program of an interpreter that is no shell.

import {
  extractHeredocs,
  type HeredocExtraction,
} from "../../analysis/capability/heredoc/heredoc-extractor.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import {
  normalizeShellRedirections,
  type ShellRedirection,
} from "../../analysis/shell/shell-redirections.ts";
import { isSubstitutionSegment } from "../../analysis/shell/shell-substitution-lex.ts";
import type {
  ShellSegment,
  ShellToken,
} from "../../analysis/shell/shell-token.ts";
import {
  holdsName,
  isKnownUse,
  isPipe,
  mayName,
  TEXT_FILE,
} from "./protected-config-body-uses.ts";

const MARK = /^<HEREDOC:sha256:[a-f0-9]{12}>$/;
const OPENED = /<<-?\w+ <HEREDOC:sha256:[a-f0-9]{12}>/g;
/** What is left of a form that is not modelled: another here-document, a number
 *  pattern of zsh, which looks like two redirections, or `{name}>`, which opens
 *  a new descriptor. */
const NOT_MODELLED = /<<|HEREDOC:|<\d*-\d*>|\{\w+\}[<>]/;
/** Longer commands are searched in full. */
const MAX_COMMANDS = 200;

/** A here-document and where its text goes. */
interface Body {
  files: readonly string[];
  /** The other words that its reader gets. */
  words: readonly ShellToken[];
  text: string;
}

/** How a Python or JavaScript program starts another one. */
const STARTS_PROGRAM =
  /system|popen|subprocess|child_process|\bpty\b|spawn|exec[lv]|\$`/i;

/** The files that `redirections` write. Undefined when one of them is another
 *  input or a descriptor whose file the text does not show. */
function writtenFiles(
  redirections: readonly ShellRedirection[],
): string[] | undefined {
  const files: string[] = [];
  for (const { operator, target } of redirections) {
    if (/^0?<<-?$/.test(operator)) continue;
    if (/^[12]?>&$/.test(operator) && /^[12]$/.test(target)) continue;
    if (!/^(?:[12]?>[>|]?|&>>?)$/.test(operator)) return undefined;
    if (target !== "/dev/null") files.push(target);
  }
  return files;
}

/** Undefined when the reader is not a known one, hands the text to a program,
 *  or writes it to another kind of file. */
function readBody(segment: ShellSegment, text: string): Body | undefined {
  const { tokens, redirections } = normalizeShellRedirections(segment.tokens);
  const files = writtenFiles(redirections);
  const [name, ...words] = tokens;
  if (files === undefined || name === undefined) return undefined;
  const isTee = name.raw === "tee";
  if (isTee)
    files.push(...words.map(({ raw }) => raw).filter((raw) => raw !== "-a"));
  const isKnown =
    isTee || name.raw === "cat"
      ? !isPipe(segment.endedBy)
      : // With another first word, the text is the input of a program not shown.
        /^(?:python3?|node|bun)$/.test(name.raw) &&
        (words[0]?.raw ?? "-") === "-";
  return isKnown && files.every((file) => TEXT_FILE.test(file))
    ? { files, words: isTee ? [] : words, text }
    : undefined;
}

/** Every body is quoted, so nothing in it is expanded, and its end is known.
 *  A delimiter with a carriage return or a joined line is not plain. */
const isPlain = (read: HeredocExtraction): boolean =>
  read.heredocs.length > 0 &&
  read.heredocs.every(
    ({ expansionDisabled, delimiter }) =>
      expansionDisabled && /^\w+$/.test(delimiter),
  ) &&
  !read.unterminated &&
  !read.framed &&
  !read.delimiterUnresolved &&
  !read.delimiterShellDependent;

/** Whether a script that starts programs names a file of another body. */
function mayStart(body: Body, written: readonly string[]): boolean {
  const { files, text } = body;
  const isNote =
    files.length > 0 && files.every((file) => /\.(?:md|txt)$/.test(file));
  const others = written.filter((file) => !files.includes(file));
  return !isNote && STARTS_PROGRAM.test(text) && holdsName(text, others);
}

/** Whether the here-documents and all other commands of the line are known.
 *  A group or a substitution is not. */
function isKnownLine(
  parsed: ParsedCommand,
  read: HeredocExtraction,
  text: string,
): boolean {
  const bodies: Body[] = [];
  const others: ShellSegment[] = [];
  for (const segment of parsed.segments) {
    if (/^[()]$/.test(segment.endedBy ?? "") || isSubstitutionSegment(segment))
      return false;
    const mark = segment.tokens.find(({ value }) => MARK.test(value))?.value;
    if (mark === undefined) {
      others.push(segment);
      continue;
    }
    const body = readBody(segment, (read.scripts.get(mark) ?? []).join("\n"));
    if (body === undefined) return false;
    bodies.push(body);
  }
  const files = bodies.flatMap((body) => body.files);
  return (
    bodies.length === read.heredocs.length &&
    !bodies.some(
      (body) =>
        mayStart(body, files) || body.words.some((w) => mayName(w, files)),
    ) &&
    others.every((other) => isKnownUse(other, parsed, text, files))
  );
}

/** `command` without its here-documents and their operators. Undefined when it
 *  has none, or when a shell may read one of them. `parsed` is the parsed
 *  `command`, read as a POSIX shell does. */
export function withoutBodies(
  command: string,
  parsed: ParsedCommand | undefined,
): string | undefined {
  if (!command.includes("<<") || command.includes("HEREDOC:")) return undefined;
  if (parsed === undefined || parsed.analysisTruncated) return undefined;
  if (process.platform === "win32" || parsed.segments.length > MAX_COMMANDS)
    return undefined;
  const read = extractHeredocs(command);
  if (!isPlain(read) || read.sanitizedCommand !== parsed.sanitizedCommand)
    return undefined;
  const text = read.sanitizedCommand.replace(OPENED, " ");
  if (NOT_MODELLED.test(text)) return undefined;
  return isKnownLine(parsed, read, text) ? text : undefined;
}
