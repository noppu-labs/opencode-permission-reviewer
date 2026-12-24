// Whether a command's `cd` steps stay in the project, although each one, read from the folder the command starts in, may seem to leave it.

import { accessSync, constants } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseCommand } from "../../analysis/capability/command-parser.ts";
import { extractHeredocs } from "../../analysis/capability/heredoc/heredoc-extractor.ts";
import { LEADING_WORD } from "../../analysis/reads/command-lines.ts";
import type { ShellSegment } from "../../analysis/shell/shell-token.ts";
import { nameOnDisk, physicalPath } from "./protected-config-reach.ts";
import { within } from "./shell-pattern-segments.ts";

const STEP_UP = /^\.\.(?:\/\.\.)*\/?$/;
/** A path without `..` that every shell takes as it is written. */
const STEP_DOWN = /^(?![-+=])(?!(?:.*\/)?\.\.(?:\/|$))[\w@%+=:,./-]+$/;
const MOVE_WORDS = /\b(?:cd|chdir|pushd|popd)\b/g;
/** Text that gives `cd`, a command name or `${ …; }` another meaning, or a
 *  line end that a shell reads as part of a name. */
const OTHER_MEANING =
  /\r|cdpath|chpwd|\bPWD=|(?:aliases|functions)\[|\$\{[\s|\\]/i;
/** A command name without quotes or patterns. One that ends in `.` or `/` is
 *  `source` or may be a folder. */
const PLAIN_NAME = /^(?!-)[\w@%+:,./-]*\w$/;
const ASSIGNMENT = /^\w+\+?=/;
/** Commands that run other text in the same shell, and words that make the
 *  next commands run never, later or more than once. */
const RUNS_MORE: ReadonlySet<string> = new Set(
  `eval source exec trap alias builtin command noglob nocorrect emulate
  autoload enable fc mapfile readarray for foreach select repeat case function
  coproc`.split(/\s+/),
);
/** When a folder above the shell's own is renamed, `..` may lead elsewhere. */
const MOVES_FOLDERS = /\b(?:mv|ln|move|rename\w*|os\.replace)\b/;

/** Whether `segment` neither moves the shell nor hides what it runs. */
function leavesShell({ tokens }: ShellSegment): boolean {
  const name = tokens.find(({ raw }) => !ASSIGNMENT.test(raw))?.raw;
  if (name === undefined) return true;
  return (
    PLAIN_NAME.test(name) &&
    !LEADING_WORD.has(name) &&
    !RUNS_MORE.has(name) &&
    !tokens.some(({ value }) => MOVES_FOLDERS.test(value))
  );
}

/** Whether a here-document may end elsewhere than it was read to end. */
function hasUnclearText(command: string): boolean {
  const read = extractHeredocs(command);
  return (
    read.unterminated ||
    read.framed ||
    read.delimiterUnresolved ||
    read.delimiterShellDependent
  );
}

const isStep = ({ tokens }: ShellSegment): boolean => tokens[0]?.raw === "cd";

/** What came before a command on its line. */
interface Before {
  onlySteps: boolean;
  /** No `&` and no parenthesis, behind which earlier commands may have run in
   *  another shell. */
  oneShell: boolean;
}

/** Whether the `cd` of `segment` surely runs, in the shell of the line, and its
 *  path can be looked up. */
function isCertain(segment: ShellSegment, before: Before): boolean {
  const { tokens, precededBy, endedBy = ";" } = segment;
  const path = tokens[1]?.raw;
  if (path === undefined || tokens.length !== 2) return false;
  if (!before.oneShell || !/^(?:;|&&)$/.test(endedBy)) return false;
  if (before.onlySteps) return STEP_UP.test(path) || STEP_DOWN.test(path);
  // Another command may have failed, or changed what is below the folder.
  return precededBy === ";" && STEP_UP.test(path);
}

/** The paths of the command's `cd` steps in order. Undefined unless all of them
 *  surely run one after the other and nothing else moves the shell. */
function stepsOf(command: string): string[] | undefined {
  const { segments, analysisTruncated } = parseCommand(command);
  if (analysisTruncated || OTHER_MEANING.test(command)) return undefined;
  if (MOVES_FOLDERS.test(command)) return undefined;
  if (process.env.CDPATH || hasUnclearText(command)) return undefined;
  const before: Before = { onlySteps: true, oneShell: true };
  const isFollowed = segments.every((segment) => {
    const known = isStep(segment)
      ? isCertain(segment, before)
      : leavesShell(segment);
    before.onlySteps &&= isStep(segment);
    before.oneShell &&= !/^[&()]$/.test(segment.endedBy ?? "");
    return known;
  });
  const steps = segments.filter(isStep).map(({ tokens }) => tokens[1]?.raw);
  // Any other `cd`, such as one in a string for another shell, is not followed.
  const isEvery = command.match(MOVE_WORDS)?.length === steps.length;
  return isFollowed && isEvery
    ? steps.filter((step) => step !== undefined)
    : undefined;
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
 *  where `..` leads from there. */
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
