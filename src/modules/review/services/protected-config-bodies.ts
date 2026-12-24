// The here-documents of a command that no shell reads: text for a file, and the program of an interpreter that is no shell.

import {
  extractHeredocs,
  type HeredocExtraction,
} from "../../analysis/capability/heredoc/heredoc-extractor.ts";
import type { ParsedCommand } from "../../analysis/capability/models/capability-types.ts";
import { shellBasename } from "../../analysis/shell/shell-lexer.ts";
import type { ShellRedirection } from "../../analysis/shell/shell-redirections.ts";
import type { ShellSegment } from "../../analysis/shell/shell-token.ts";
import {
  foldName,
  INTERPRETERS,
  isPipe,
  mayBeShell,
  readSimpleCommand,
  type SimpleCommand,
  TEXT_FILE,
} from "./protected-config-body-commands.ts";
import { BodyUses } from "./protected-config-body-uses.ts";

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
  segment: ShellSegment;
  files: readonly string[];
  /** The text goes to files only, so a pipe after a group does not get it. */
  isKept: boolean;
  text: string;
}

/** How a Python or JavaScript program starts another one. */
const STARTS_PROGRAM =
  /\b(?:system|popen|subprocess|child_process|pty|spawn\w*|exec[lv]\w*)\b|\$`/i;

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

/** Whether a known reader takes the text and hands it to no program. */
function isKnownReader(
  { name, words }: SimpleCommand,
  endedBy: string | undefined,
): boolean {
  if (name === "cat" || name === "tee") return !isPipe(endedBy);
  // With another first word, the text is the input of a program not shown.
  return INTERPRETERS.has(name) && (words[0]?.value ?? "-") === "-";
}

const writesOnly = ({ redirections }: SimpleCommand): boolean =>
  redirections.some(({ operator }) => operator.includes(">")) &&
  redirections.every(({ operator }) => /^(?:1?>[>|]?|0?<<-?)$/.test(operator));

/** Undefined when the reader is not a known one, or writes the text to another
 *  kind of file. */
function readBody(
  segment: ShellSegment,
  scripts: HeredocExtraction["scripts"],
): Body | undefined {
  const reader = readSimpleCommand(segment.tokens);
  const files = writtenFiles(reader.redirections);
  if (files === undefined || !isKnownReader(reader, segment.endedBy))
    return undefined;
  const { name, words } = reader;
  if (name === "tee")
    files.push(...words.map(({ value }) => value).filter((w) => w !== "-a"));
  if (!files.every((file) => TEXT_FILE.test(file))) return undefined;
  const mark = segment.tokens.find(({ value }) => MARK.test(value))?.value;
  return {
    segment,
    files,
    isKept: INTERPRETERS.has(name) || (name === "cat" && writesOnly(reader)),
    text: (scripts.get(mark ?? "") ?? []).join("\n"),
  };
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

/** The here-documents of `parsed`, or undefined when one is not known. */
function bodiesOf(
  { segments }: ParsedCommand,
  { heredocs, scripts }: HeredocExtraction,
): Body[] | undefined {
  const bodies: Body[] = [];
  for (const segment of segments) {
    if (!segment.tokens.some(({ value }) => MARK.test(value))) continue;
    const body = readBody(segment, scripts);
    if (body === undefined) return undefined;
    bodies.push(body);
  }
  return bodies.length === heredocs.length ? bodies : undefined;
}

const isNote = ({ files }: Body): boolean =>
  files.length > 0 && files.every((file) => /\.(?:md|txt)$/.test(file));

/** Whether a script among `bodies` starts programs and names a file that
 *  another one writes: it could give that file to a shell. */
function mayStartAnother(bodies: readonly Body[]): boolean {
  const written = bodies.flatMap(({ files }) => files);
  return bodies.some((body) => {
    if (isNote(body) || !STARTS_PROGRAM.test(body.text)) return false;
    const text = foldName(body.text);
    return written.some(
      (file) =>
        !body.files.includes(file) &&
        text.includes(foldName(shellBasename(file))),
    );
  });
}

/** Whether a shell may read one of `bodies` through the commands of the line. */
function mayRunText(
  parsed: ParsedCommand,
  text: string,
  bodies: readonly Body[],
): boolean {
  if (mayStartAnother(bodies)) return true;
  const files = bodies.flatMap((body) => body.files);
  const uses = new BodyUses(parsed, text, files);
  return parsed.segments.some((segment, index) => {
    if (mayBeShell(segment)) return true;
    const body = bodies.find((one) => one.segment === segment);
    if (body !== undefined) return !body.isKept && uses.isGrouped(index);
    return files.length > 0 && uses.mayHandOn(index);
  });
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
  const bodies = bodiesOf(parsed, read);
  if (bodies === undefined || mayRunText(parsed, text, bodies))
    return undefined;
  return text;
}
