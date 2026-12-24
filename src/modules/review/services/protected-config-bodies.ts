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
import { hasPlainDelimiters } from "./protected-config-delimiters.ts";

const MARK = /^<HEREDOC:sha256:[a-f0-9]{12}>$/;
const OPENED = /<<-?\w+ <HEREDOC:sha256:[a-f0-9]{12}>/g;
/** What is left of a form that is not modelled: another here-document, a number
 *  pattern of zsh, which looks like two redirections, `{name}>`, which opens a
 *  new descriptor, or `&>`, a redirection that shells read differently. */
const NOT_MODELLED = /<<|HEREDOC:|<\d*-\d*>|\{\w+\}[<>]|&(?:\\\r?\n)*>/;
const NOTE = /\.(?:md|txt)$/;
/** Longer commands are searched in full. */
const MAX_COMMANDS = 200;
/** With more, comparing every word with every written file takes too long. */
const MAX_WRITTEN_FILES = 20;

/** A here-document and where its text goes. */
interface Body {
  files: readonly string[];
  /** The other words that its reader gets. */
  words: readonly ShellToken[];
  text: string;
  /** A script or a source file, not a note or a text that is only shown. */
  isProgram: boolean;
}

/** A command without its here-documents and their operators. */
export interface BareCommand {
  text: string;
  /** The left-out texts that are a script or a source file. */
  programs: readonly string[];
}

/** Undefined when one of `redirections` is another input or a descriptor whose
 *  file the text does not show. */
function writtenFiles(
  redirections: readonly ShellRedirection[],
): string[] | undefined {
  const files: string[] = [];
  for (const { operator, target } of redirections) {
    if (/^0?<<-?$/.test(operator)) continue;
    if (/^[12]?>&$/.test(operator) && /^[12]$/.test(target)) continue;
    if (!/^[12]?>[>|]?$/.test(operator)) return undefined;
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
  const isCopied = isTee || name.raw === "cat";
  const isKnown = isCopied
    ? !isPipe(segment.endedBy)
    : // With another first word, the text is the input of a program not shown.
      /^(?:python3?|node|bun)$/.test(name.raw) &&
      (words[0]?.raw ?? "-") === "-";
  const isProgram = !isCopied || files.some((file) => !NOTE.test(file));
  return isKnown && files.every((file) => TEXT_FILE.test(file))
    ? { files, words: isTee ? [] : words, text, isProgram }
    : undefined;
}

/** Whether a script names a file of another body, which it could then start. */
function mayStart(
  { files, text, isProgram }: Body,
  written: readonly string[],
): boolean {
  const isNote = files.length > 0 && !isProgram;
  const others = written.filter((file) => !files.includes(file));
  return !isNote && holdsName(text, others);
}

/** The here-documents of a line on which all commands are known. A group or a
 *  substitution is not. */
function knownBodies(
  parsed: ParsedCommand,
  read: HeredocExtraction,
  text: string,
): Body[] | undefined {
  const bodies: Body[] = [];
  const others: ShellSegment[] = [];
  for (const segment of parsed.segments) {
    if (/^[()]$/.test(segment.endedBy ?? "") || isSubstitutionSegment(segment))
      return undefined;
    const mark = segment.tokens.find(({ value }) => MARK.test(value))?.value;
    if (mark === undefined) {
      others.push(segment);
      continue;
    }
    const body = readBody(segment, (read.scripts.get(mark) ?? []).join("\n"));
    if (body === undefined) return undefined;
    bodies.push(body);
  }
  const files = bodies.flatMap((body) => body.files);
  const isKnown =
    bodies.length === read.heredocs.length &&
    files.length <= MAX_WRITTEN_FILES &&
    !bodies.some(
      (body) =>
        mayStart(body, files) || body.words.some((w) => mayName(w, files)),
    ) &&
    others.every((other) => isKnownUse(other, parsed, text, files));
  return isKnown ? bodies : undefined;
}

/** Undefined when `command` has no here-document or a shell may read one of
 *  them, and also on Windows, for a form that is not modelled and above the
 *  limits. `parsed` is the parsed
 *  `command`, read as a POSIX shell does. */
export function withoutBodies(
  command: string,
  parsed: ParsedCommand | undefined,
): BareCommand | undefined {
  if (!command.includes("<<") || command.includes("HEREDOC:")) return undefined;
  if (parsed === undefined || parsed.analysisTruncated) return undefined;
  if (process.platform === "win32" || parsed.segments.length > MAX_COMMANDS)
    return undefined;
  const read = extractHeredocs(command);
  if (read.unterminated || read.framed) return undefined;
  if (read.sanitizedCommand !== parsed.sanitizedCommand) return undefined;
  if (!hasPlainDelimiters(command, read)) return undefined;
  const text = read.sanitizedCommand.replace(OPENED, " ");
  if (NOT_MODELLED.test(text)) return undefined;
  const programs = knownBodies(parsed, read, text)?.filter(
    ({ isProgram }) => isProgram,
  );
  return programs && { text, programs: programs.map((body) => body.text) };
}
