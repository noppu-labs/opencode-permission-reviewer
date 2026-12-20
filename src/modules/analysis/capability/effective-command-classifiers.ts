// The per-command classifiers analyzeCapability runs on each effective command, in their fixed order.

import { shellBasename } from "../shell/shell-lexer.ts";
import type { ShellToken } from "../shell/shell-token.ts";
import { executableFamily } from "../walk/executable-family.ts";
import type { CapabilityFacts } from "./capability-facts.ts";
import {
  classifyReadOnlyToolMutation,
  classifyRecognition,
} from "./executable-recognition.ts";
import {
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
  const base = executableFamily(shellBasename(first.value));
  const mutatesReadOnlyTool = classifyReadOnlyToolMutation(
    cmd,
    base,
    facts,
    context,
  );
  classifyRecognition(base, mutatesReadOnlyTool, facts);
  classifyInterpreter(cmd, base, facts, context);
  classifyCodeBuiltin(cmd, base, facts, context);
  classifyPathRun(cmd, base, facts, context);
  classifyProgramRunner(cmd, base, facts);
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
  // No privilege-wrapper classifier: `classifySegmentHeads` detects those
  // wrappers before the lexer peels them.
  classifyServiceManager(base, facts);
  classifyPersistenceTool(base, facts);
  // No background-job classifier: `&` is a segment separator, and
  // `nohup`/`setsid`/`disown` are detected on the segment head.
}
