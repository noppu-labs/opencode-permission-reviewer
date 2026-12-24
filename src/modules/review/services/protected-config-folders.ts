// Whether a command's `cd` steps stay in the project, although each one, read from the folder the command starts in, may seem to leave it.

import { accessSync, constants } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseCommand } from "../../analysis/capability/command-parser.ts";
import { extractHeredocs } from "../../analysis/capability/heredoc/heredoc-extractor.ts";
import { LEADING_WORD } from "../../analysis/reads/command-lines.ts";
import { readOnlyCommand } from "../../analysis/reads/read-only-command.ts";
import { normalizeShellRedirections } from "../../analysis/shell/shell-redirections.ts";
import type {
  ShellSegment,
  ShellToken,
} from "../../analysis/shell/shell-token.ts";
import { nameOnDisk, physicalPath } from "./protected-config-reach.ts";
import { within } from "./shell-pattern-segments.ts";

const STEP_UP = /^\.\.(?:\/\.\.)*\/?$/;
/** A path without `..` that every shell takes as it is written. */
const STEP_DOWN = /^(?![-+=])(?!(?:.*\/)?\.\.(?:\/|$))[\w@%+=:,./-]+$/;
const MOVE_WORDS = /\b(?:cd|chdir|pushd|popd)\b/g;
/** Text that gives `cd`, a command name or `${ …; }` another meaning. */
const OTHER_MEANING =
  /cdpath|chpwd|\bPWD=|(?:aliases|functions)(?:\[|\+?=)|\$\{[\s|\\]/i;
/** A command name without quotes or patterns. One that ends in `.` or `/` is
 *  `source` or may be a folder. */
const PLAIN_NAME = /^(?!-)[\w@%+:,./-]*\w$/;
const ASSIGNMENT = /^\w+\+?=/;
/** Commands that run other text in the same shell or may give a command name
 *  another meaning, and words that make the next command run later or more than
 *  once. */
const RUNS_MORE: ReadonlySet<string> = new Set(
  `eval source exec trap alias builtin command noglob nocorrect emulate
  autoload enable fc mapfile readarray for repeat function coproc set typeset
  declare local export readonly read zstyle`.split(/\s+/),
);
/** When a folder above the shell's own is moved, `..` may lead elsewhere. */
const MOVES_FOLDERS = /\b(?:g?mv|ln|trash|move|rename\w*|os\.replace)\b/;
/** An interpreter with its program in a here-document or in one word without
 *  expansions, and no other argument. */
const SHOWN_PROGRAM =
  /^(?:(?:python3?|node|bun)(?: -)? <<-?\w+ <HEREDOC:sha256:[a-f0-9]{12}>|(?:python3? -c|(?:node|bun) -e) (?:'[^']*'|"[^"$`\\]*"))$/;

/** Whether the first word after the command `name` is an option, or may be one
 *  because a variable, a group or a pattern holds it. */
function mayHaveOption(tokens: readonly ShellToken[], name: string): boolean {
  const words = normalizeShellRedirections([...tokens]).tokens;
  const first = words[words.findIndex(({ raw }) => raw === name) + 1];
  return /^[-${`*?[]/.test(first?.raw.replace(/['"\\]/g, "") ?? "");
}

/** Whether `segment` neither moves the shell nor hides what it runs. `print` and
 *  `printf` can set a variable with an option. */
function leavesShell({ tokens }: ShellSegment): boolean {
  const name = tokens.find(({ raw }) => !ASSIGNMENT.test(raw))?.raw;
  if (name === undefined) return true;
  return (
    PLAIN_NAME.test(name) &&
    !LEADING_WORD.has(name) &&
    !RUNS_MORE.has(name) &&
    !tokens.some(({ value }) => MOVES_FOLDERS.test(value)) &&
    !(/^printf?$/.test(name) && mayHaveOption(tokens, name))
  );
}

/** Whether the text shows what `segment` runs, in the shell of the line: a
 *  program written out in full, or a command that only reads. */
function isShown({ tokens, endedBy = ";" }: ShellSegment): boolean {
  const text = tokens.map(({ raw }) => raw).join(" ");
  return (
    !/^[&()]$/.test(endedBy) &&
    (SHOWN_PROGRAM.test(text) || readOnlyCommand(text) !== undefined)
  );
}

/** Whether a word with another meaning, a moved folder, `CDPATH`, or a
 *  here-document whose end or text is not certain rules the steps out. */
function rulesOutSteps(command: string): boolean {
  const read = extractHeredocs(command);
  return (
    OTHER_MEANING.test(command) ||
    MOVES_FOLDERS.test(command) ||
    Boolean(process.env.CDPATH) ||
    read.unterminated ||
    read.framed ||
    read.heredocs.some(({ expansionDisabled }) => !expansionDisabled)
  );
}

const isStep = ({ tokens }: ShellSegment): boolean =>
  tokens.length === 2 && tokens[0]?.raw === "cd";

/** Whether a step surely runs and its path can be looked up. Another command
 *  before it may have failed, or changed what is below the folder. */
function isCertain(segment: ShellSegment, isAfterOther: boolean): boolean {
  const { tokens, precededBy, endedBy = ";" } = segment;
  const path = tokens[1]?.raw ?? "";
  if (!/^(?:;|&&)$/.test(endedBy)) return false;
  if (STEP_UP.test(path)) return !isAfterOther || precededBy === ";";
  return !isAfterOther && STEP_DOWN.test(path);
}

/** The paths of the command's `cd` steps in order. Undefined unless all of them
 *  surely run one after the other, nothing else moves the shell, and the text
 *  shows what runs before the last one. */
function stepsOf(command: string): string[] | undefined {
  const { segments, analysisTruncated } = parseCommand(command);
  if (analysisTruncated || rulesOutSteps(command)) return undefined;
  const kinds = segments.map(isStep);
  const last = kinds.lastIndexOf(true);
  const other = kinds.indexOf(false);
  const isFollowed = segments.every((segment, index) =>
    isStep(segment)
      ? isCertain(segment, other !== -1 && index > other)
      : leavesShell(segment) && (index > last || isShown(segment)),
  );
  const steps = segments
    .filter(isStep)
    .map(({ tokens }) => tokens[1]?.raw ?? "");
  // Any other `cd`, such as one in a string for another shell, is not followed.
  const isEvery = command.match(MOVE_WORDS)?.length === steps.length;
  return isFollowed && isEvery ? steps : undefined;
}

/** The real paths of `directories`, but not of one that holds a target, such as
 *  the home directory, or is part of one. */
export function projectRoots(
  directories: readonly string[],
  targets: readonly string[],
): string[] {
  const isApart = (root: string): boolean =>
    !targets.some((target) => within(target, root) || within(root, target));
  const absolute = directories.filter((path) => isAbsolute(path));
  return absolute.map(physicalPath).filter(isApart);
}

/** OpenCode takes the path of every `cd` from the folder the command starts
 *  in, so after `cd a/b` it reads `cd ../..` as two folders above the start.
 *  True when each of `patterns` is such a folder, and the steps, taken one
 *  after the other, lead only to folders on disk inside one of `own`, the
 *  `projectRoots`. A step through a link does not count: shells differ in
 *  where `..` leads from there. What else the command names in such a folder
 *  is not looked at: OpenCode asks about the folders of `cd` only, and about
 *  the command on its own. */
export function staysInside(
  patterns: readonly string[],
  command: string,
  start: string,
  own: readonly string[],
): boolean {
  const steps = stepsOf(command);
  if (steps === undefined || patterns.length === 0) return false;
  const named = new Set(steps.map((step) => join(resolve(start, step), "*")));
  if (!patterns.every((pattern) => named.has(pattern))) return false;
  try {
    const realStart = nameOnDisk(start);
    let at = start;
    return [".", ...steps].every((step) => {
      at = resolve(at, step);
      const real = nameOnDisk(at);
      // Throws unless it is a folder that a shell can enter.
      accessSync(`${real}/.`, constants.X_OK);
      return (
        real === join(realStart, relative(start, at)) &&
        own.some((root) => within(real, root))
      );
    });
  } catch {
    return false;
  }
}
