// Code-execution classifiers for the forms that run something else: eval and source, programs run by path, and package runners.

import { shellBasename } from "../shell/shell-lexer.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import {
  CODE_BUILTINS,
  FETCHING_RUNNERS,
  MANIFEST_RUNNERS,
  PROGRAM_RUNNERS,
} from "./bash-command-tables.ts";
import { type CapabilityFacts, mayBeInWorkspace } from "./capability-facts.ts";
import { isKnownExecutable } from "./executable-recognition.ts";
import type { CommandContext } from "./execution-classifiers.ts";

/** A head that names a location on the network, which no shell runs. */
const URL_HEAD = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

/** A file name: characters a program name has, at least one of them a letter,
 *  digit, underscore or dot (so a lone `}` left by a split expansion is not one). */
const FILE_NAME = /^(?=.*[\w.])[\w.+@%~${}-]+$/;

/** The name of a directory entry that is no program: `.` and `..`. */
const DOTS_ONLY = /^\.+$/;

/** Whether a head reads as a path to a program. Heads the lexer produces
 *  from other text do not: the text of a command substitution, a word with
 *  blanks, an option or an assignment, a location on the network, or a path
 *  whose last component is not a file name. */
function isProgramPath(head: string, quoted: boolean): boolean {
  if (!head.includes("/") || head.startsWith("-")) return false;
  // A quoted word is one word as written, blanks and `=` included.
  if (!quoted && /[\s=]/.test(head)) return false;
  if (URL_HEAD.test(head) || /\$\(|`/.test(head)) return false;
  const name = head.slice(head.lastIndexOf("/") + 1);
  if (DOTS_ONLY.test(name)) return false;
  return quoted ? name !== "" && !/[\\/]/.test(name) : FILE_NAME.test(name);
}

/** Whether the word was quoted whole. */
function isQuoted(token: ShellToken): boolean {
  return (
    token.spans !== undefined &&
    token.spans.length > 0 &&
    token.spans.every(({ quoted }) => quoted)
  );
}

/** A word that names a path. A quoted leading `~` is a directory named `~`
 *  below the working directory, not the home directory. */
function namedPath(token: ShellToken): string {
  const quotedLead = token.spans?.[0]?.quoted === true;
  return quotedLead && token.value.startsWith("~")
    ? `./${token.value}`
    : token.value;
}

/** `eval` runs the words it is given as a command line; `source` and `.` run
 *  a file, a repository file when it may be inside the workspace. */
export function classifyCodeBuiltin(
  cmd: readonly ShellToken[],
  base: string,
  facts: CapabilityFacts,
  context: CommandContext,
): void {
  if (base === "builtin") {
    const rest = cmd.slice(cmd[1]?.value === "--" ? 2 : 1);
    const named = rest[0];
    if (named !== undefined)
      classifyCodeBuiltin(rest, shellBasename(named.value), facts, context);
    return;
  }
  if (!CODE_BUILTINS.has(base)) return;
  const operand = cmd.slice(1).find(({ value }) => !value.startsWith("-"));
  if (operand === undefined && context.operandSubstitution !== true) return;
  facts.executesCode = true;
  facts.newFormExecution = true;
  if (base === "eval") facts.createsAdHocCode = true;
  else if (
    operand !== undefined &&
    mayBeInWorkspace(namedPath(operand), context)
  )
    facts.executesRepositoryCode = true;
}

/** A command whose head is a path to a program the classifiers do not know
 *  runs that program. */
export function classifyPathRun(
  cmd: readonly ShellToken[],
  base: string,
  facts: CapabilityFacts,
  context: CommandContext,
): void {
  const head = cmd[0];
  if (head === undefined || context.afterSubstitution === true) return;
  if (!isProgramPath(head.value, isQuoted(head))) return;
  if (isKnownExecutable(base)) return;
  facts.executesCode = true;
  facts.newFormExecution = true;
  if (mayBeInWorkspace(namedPath(head), context))
    facts.executesRepositoryCode = true;
}

function matches(
  table: ReadonlyMap<string, ReadonlySet<string> | null>,
  base: string,
  subcommand: string | undefined,
): boolean {
  const subcommands = table.get(base);
  if (subcommands === undefined) return false;
  return (
    subcommands === null ||
    (subcommand !== undefined && subcommands.has(subcommand))
  );
}

/** Package runners (`npx`, `uv run`, `npm start`, …) run a program: the one
 *  they fetch, or a script of the repository. */
export function classifyProgramRunner(
  cmd: readonly ShellToken[],
  base: string,
  facts: CapabilityFacts,
): void {
  const subcommand = cmd[1]?.value;
  if (!matches(PROGRAM_RUNNERS, base, subcommand)) return;
  facts.executesCode = true;
  facts.newFormExecution = true;
  facts.childProcesses = true;
  if (matches(FETCHING_RUNNERS, base, subcommand)) facts.networkPossible = true;
  if (subcommand !== undefined && MANIFEST_RUNNERS.get(base)?.has(subcommand))
    facts.executesRepositoryCode = true;
}
