// The per-command classifiers analyzeCapability runs on each effective command, in their fixed order.

import { shellBasename } from "../shell/shell-lexer.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import { executableFamily } from "../walk/executable-family.ts";
import type { CapabilityFacts } from "./capability-facts.ts";
import {
  classifyReadOnlyToolMutation,
  classifyRecognition,
  isKnownExecutable,
} from "./executable-recognition.ts";
import {
  addsPackageForm,
  type CommandContext,
  classifyInterpreter,
  classifyPackageManager,
  classifyTestRunner,
  classifyTestSubcommand,
} from "./execution-classifiers.ts";
import {
  classifyDeletion,
  classifyFileMutation,
  classifyFileWrite,
} from "./file-effect-classifiers.ts";
import { noteNamedPaths } from "./named-path-writes.ts";
import {
  classifyGit,
  classifyNetworkClient,
  classifySshTool,
} from "./network-classifiers.ts";
import { classifyOperandWrites } from "./operand-writes.ts";
import {
  classifyPersistenceTool,
  classifyServiceManager,
} from "./process-classifiers.ts";
import {
  classifyCodeBuiltin,
  classifyPathRun,
  classifyProgramRunner,
} from "./program-runners.ts";

/** `base` is the executable's family, so a versioned name (`python3.12`,
 *  `node22`, `pip3.12`, `pytest-3`) is classified as its unversioned one.
 *
 *  Every classifier runs on every command, in this order: a command can
 *  match several (bun is an interpreter and a package manager, rsync a
 *  network client and a mutation tool, shred a writer and a deleter). */
export function classifyEffectiveCommand(
  cmd: ShellToken[],
  facts: CapabilityFacts,
  context: CommandContext,
): void {
  const first = cmd[0];
  if (first === undefined) return;
  const named = shellBasename(first.value);
  const base = isKnownExecutable(named) ? named : executableFamily(named);
  // The classifiers that predate the program-path, runner, `eval` and
  // versioned-name forms run on their own, so what they set can be told apart.
  const earlier = takeExecution(facts);
  classifyEarlierForms(cmd, base, facts, context);
  const executes =
    facts.executesCode ||
    facts.createsAdHocCode ||
    (facts.invokesPackageLifecycle && !addsPackageForm(cmd, base));
  // A versioned name reaches its classifiers only through its family.
  if (executes && base === named) facts.establishedExecution = true;
  else if (
    facts.executesCode ||
    facts.createsAdHocCode ||
    facts.invokesPackageLifecycle
  )
    facts.newFormExecution = true;
  giveBackExecution(facts, earlier);
  classifyCodeBuiltin(cmd, base, facts, context);
  classifyPathRun(cmd, base, facts, context);
  classifyProgramRunner(cmd, base, facts);
}

type ExecutionFacts = Pick<
  CapabilityFacts,
  "executesCode" | "createsAdHocCode" | "invokesPackageLifecycle"
>;

function takeExecution(facts: CapabilityFacts): ExecutionFacts {
  const taken = {
    executesCode: facts.executesCode,
    createsAdHocCode: facts.createsAdHocCode,
    invokesPackageLifecycle: facts.invokesPackageLifecycle,
  };
  facts.executesCode = false;
  facts.createsAdHocCode = false;
  facts.invokesPackageLifecycle = false;
  return taken;
}

function giveBackExecution(
  facts: CapabilityFacts,
  taken: ExecutionFacts,
): void {
  facts.executesCode ||= taken.executesCode;
  facts.createsAdHocCode ||= taken.createsAdHocCode;
  facts.invokesPackageLifecycle ||= taken.invokesPackageLifecycle;
}

function classifyEarlierForms(
  cmd: ShellToken[],
  base: string,
  facts: CapabilityFacts,
  context: CommandContext,
): void {
  const mutatesReadOnlyTool = classifyReadOnlyToolMutation(
    cmd,
    base,
    facts,
    context,
  );
  classifyRecognition(base, mutatesReadOnlyTool, facts);
  classifyInterpreter(cmd, base, facts, context);
  classifyTestRunner(base, facts);
  classifyTestSubcommand(cmd, base, facts);
  classifyPackageManager(cmd, base, facts);
  classifyNetworkClient(cmd, base, facts);
  classifySshTool(cmd, base, facts);
  classifyFileWrite(cmd, base, facts, context);
  classifyFileMutation(cmd, base, facts, context);
  classifyDeletion(cmd, base, facts, context);
  classifyOperandWrites(cmd, base, facts, context);
  classifyGit(cmd, base, facts, context);
  noteNamedPaths(cmd, base, facts, context);
  // No privilege-wrapper classifier: `classifySegmentHeads` detects those
  // wrappers before the lexer peels them.
  classifyServiceManager(base, facts);
  classifyPersistenceTool(base, facts);
  // No background-job classifier: `&` is a segment separator, and
  // `nohup`/`setsid`/`disown` are detected on the segment head.
}
