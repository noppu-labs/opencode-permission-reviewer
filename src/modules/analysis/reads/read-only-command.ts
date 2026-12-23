// Shows, where it can, that a bash command only reads: every command in it is a known tool in a form that writes nothing.

import { parseCommand } from "../capability/command-parser.ts";
import type {
  ParsedCommand,
  Redirection,
} from "../capability/models/capability-types.ts";
import { redirectionsIn } from "../shell/shell-redirection-operators.ts";
import { normalizeShellRedirections } from "../shell/shell-redirections.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import { commandLines, LEADING_WORD } from "./command-lines.ts";
import { outputsOf } from "./outputs.ts";
import { isOutputSetting, isPlainName } from "./shell-names.ts";
import { hasPlainForms } from "./text-forms.ts";
import { MOVES, toolReads } from "./tools.ts";
import { assignmentIn, Variables } from "./variables.ts";
import { type ReadWord, readWord } from "./word-reading.ts";

/*
 * A command is taken to only read when every form in it is one that the
 * readers in this folder model. Anything else, such as an unknown program or
 * option, a function, an alias, `eval` or a variable that could hold an
 * option, gives no answer, so a caller must treat it as a possible write.
 */

export interface ReadOnlyCommand {
  /** Full paths of the files that output redirections name, as written. */
  outputs: readonly string[];
  /** A git command reads the repository that the command starts in. */
  readsRepository: boolean;
}

const MAX_WORDS = 2000;
const CLOSING_WORD = new Set(["done", "fi", "}"]);
interface Line {
  words: readonly ReadWord[];
  raws: readonly string[];
  redirections: readonly Redirection[];
}

function readAll(tokens: readonly ShellToken[]): ReadWord[] | undefined {
  const words: ReadWord[] = [];
  for (const token of tokens) {
    const word = readWord(token);
    if (word === undefined) return undefined;
    words.push(word);
  }
  return words;
}

/** The words of one command without its redirections and leading words. */
function readLine(tokens: ShellToken[]): Line | undefined {
  if (readAll(tokens) === undefined) return undefined;
  const split = normalizeShellRedirections(tokens);
  const operators = tokens.flatMap(redirectionsIn);
  // One without a target is left out of the list, so the counts differ.
  if (operators.length !== split.redirections.length) return undefined;
  const words = readAll(split.tokens);
  if (words === undefined) return undefined;
  let start = 0;
  while (LEADING_WORD.has(split.tokens[start]?.raw ?? "")) start += 1;
  return {
    words: words.slice(start),
    raws: split.tokens.slice(start).map(({ raw }) => raw),
    redirections: split.redirections,
  };
}

function noteLoop({ words, raws }: Line, variables: Variables): boolean {
  const name = raws[1] ?? "";
  if (!isPlainName(name) || raws[2] !== "in") return false;
  for (const value of words.slice(3)) variables.add(name, value);
  return true;
}

function noteRead({ raws }: Line, variables: Variables): boolean {
  const names = raws.slice(1).filter((raw) => raw !== "-r");
  for (const name of names) variables.add(name, undefined);
  return names.every(isPlainName);
}

/** Records the variables a command sets. False when it sets one that could
 *  change what later commands do. */
function noteVariables(line: Line, variables: Variables): boolean {
  if (line.raws[0] === "for") return noteLoop(line, variables);
  if (line.raws[0] === "read") return noteRead(line, variables);
  for (const raw of line.raws) {
    const assignment = assignmentIn(raw);
    if (assignment === undefined) return true;
    const { name, value } = assignment;
    if (!isPlainName(name) && !isOutputSetting(name, value)) return false;
    variables.add(name, value);
  }
  return true;
}

function lineReads(line: Line, variables: Variables, moved: boolean): boolean {
  const { raws } = line;
  if (raws[0] === "for" || raws[0] === "read") return true;
  const start = raws.findIndex((raw) => assignmentIn(raw) === undefined);
  const name = line.words[start];
  if (name === undefined) return true;
  if (start === 0 && CLOSING_WORD.has(name.text)) return raws.length === 1;
  // zsh ends or starts a block at a bare brace anywhere in a command.
  if (raws.includes("{") || raws.includes("}")) return false;
  // The words may be glued to the substitution that ends the assignment.
  if (raws.slice(0, start).some((raw) => raw.endsWith("$"))) return false;
  return toolReads(name, line.words.slice(start + 1), { variables, moved });
}

const isGit = ({ words }: Line): boolean =>
  words.some(({ text }) => /(?:^|\/)git$/.test(text));

function isModelled(parsed: ParsedCommand): boolean {
  return (
    !parsed.analysisTruncated &&
    !parsed.shellDependentQuoting &&
    parsed.stdinCode !== true &&
    parsed.remoteCommands === undefined &&
    parsed.heredocs.length === 0
  );
}

function readLines(parsed: ParsedCommand): Line[] | undefined {
  const commands = commandLines(parsed);
  if (commands === undefined) return undefined;
  if (commands.reduce((sum, { length }) => sum + length, 0) > MAX_WORDS)
    return undefined;
  const lines: Line[] = [];
  for (const tokens of commands) {
    const line = readLine(tokens);
    if (line === undefined) return undefined;
    lines.push(line);
  }
  return lines;
}

/** What a command that only reads does besides, or undefined when the text
 *  does not show that it only reads. `known` is the parsed `text`. */
export function readOnlyCommand(
  text: string,
  known?: ParsedCommand,
): ReadOnlyCommand | undefined {
  if (!hasPlainForms(text)) return undefined;
  const parsed = known ?? parseCommand(text);
  if (!isModelled(parsed)) return undefined;
  const lines = readLines(parsed);
  if (lines === undefined || lines.length === 0) return undefined;
  const variables = new Variables();
  if (!lines.every((line) => noteVariables(line, variables))) return undefined;
  const moved = lines.some(({ words }) =>
    words.some(({ text }) => MOVES.has(text)),
  );
  if (!lines.every((line) => lineReads(line, variables, moved)))
    return undefined;
  const outputs = outputsOf(lines.flatMap((line) => line.redirections));
  if (outputs === undefined) return undefined;
  return { outputs, readsRepository: lines.some(isGit) };
}
