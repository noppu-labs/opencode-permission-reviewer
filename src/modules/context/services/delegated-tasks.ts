// Delegated tasks: the subtask and task-tool parts of a parent session that created this session, as intent blocks.

import type { IntentBlock } from "../../../kernel/actor-context-types.ts";
import type { MessageWithParts } from "../models/message.ts";
import { prov } from "./provenance.ts";

function promptOrDescription(
  record: Record<string, unknown> | undefined,
): string | undefined {
  return typeof record?.prompt === "string"
    ? record.prompt
    : typeof record?.description === "string"
      ? record.description
      : undefined;
}

/** Whether a V1 task-tool state records that it spawned a different child session. */
function spawnedOtherChild(
  state: Record<string, unknown> | undefined,
  childSessionID: string,
): boolean {
  const metadata = state?.metadata as Record<string, unknown> | undefined;
  return (
    typeof metadata?.sessionId === "string" &&
    metadata.sessionId !== childSessionID
  );
}

function callInput(
  state: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  return typeof state?.input === "object" && state?.input !== null
    ? (state.input as Record<string, unknown>)
    : undefined;
}

/** Whether a V2 subagent state names a known child and only this child: the
 *  host-stamped `metadata.sessionID` (progress and result) and/or the
 *  follow-up `input.sessionID`. A call with no known child id is not attributed. */
function targetsChild(
  state: Record<string, unknown> | undefined,
  childSessionID: string,
): boolean {
  const metadata = state?.metadata as Record<string, unknown> | undefined;
  const input = callInput(state);
  const ids = [
    typeof metadata?.sessionID === "string" ? metadata.sessionID : undefined,
    typeof input?.sessionID === "string" ? input.sessionID : undefined,
  ].filter((id): id is string => id !== undefined);
  return ids.length > 0 && ids.every((id) => id === childSessionID);
}

/** The task text of a subtask part, or of a V1 task / V2 subagent tool part
 *  delegating to this child: read from the part first and then from the call
 *  arguments. */
function delegatedTaskText(
  part: Record<string, unknown>,
  childSessionID: string,
): string | undefined {
  const isSubtask = part.type === "subtask";
  const tool = part.type === "tool" ? part.tool : undefined;
  const isTaskTool = tool === "task";
  const isSubagentTool = tool === "subagent";
  if (!isSubtask && !isTaskTool && !isSubagentTool) return undefined;
  const state = isSubtask
    ? undefined
    : (part.state as Record<string, unknown> | undefined);
  if (isTaskTool && spawnedOtherChild(state, childSessionID)) return undefined;
  if (isSubagentTool && !targetsChild(state, childSessionID)) return undefined;
  const fromInput = promptOrDescription(callInput(state));
  return promptOrDescription(part) ?? fromInput;
}

function taskStartedAt(part: Record<string, unknown>): number | undefined {
  return typeof part.time === "object" &&
    part.time !== null &&
    "start" in part.time &&
    typeof (part.time as Record<string, unknown>).start === "number"
    ? ((part.time as Record<string, unknown>).start as number)
    : undefined;
}

function delegatedTaskBlock(
  sessionID: string,
  message: MessageWithParts,
  part: Record<string, unknown>,
  text: string,
): IntentBlock {
  const createdAt = taskStartedAt(part);
  return {
    sessionID,
    messageID: typeof message.info.id === "string" ? message.info.id : "",
    actor: "assistant",
    text,
    synthetic: false,
    ...(createdAt === undefined ? {} : { createdAt }),
    provenance: prov<"intent">("intent", "parent-session", "high"),
  };
}

/** A delegation recorded as a subtask or delegation-tool part in a parent
 *  session. V1 `task` parts carry the child id in `state.metadata.sessionId`;
 *  V2 `subagent` parts carry it in `state.metadata.sessionID` (progress and
 *  result) or, for a follow-up, in `state.input.sessionID`. Only the delegation
 *  for THIS session is recorded; on V2 a call without a matching known child
 *  id is not recorded, so sibling subagent briefs and unattributable calls are
 *  never attributed to the request under review. The task text is read from
 *  `part.prompt` / `part.description` and, for the normal tool-part shape, from
 *  the persisted call arguments in `state.input`. */
export function extractDelegatedTasks(
  messages: MessageWithParts[],
  sessionID: string,
  childSessionID: string,
): IntentBlock[] {
  const blocks: IntentBlock[] = [];
  for (const message of messages) {
    for (const part of message.parts as Array<Record<string, unknown>>) {
      const text = delegatedTaskText(part, childSessionID);
      if (!text?.trim()) continue;
      blocks.push(delegatedTaskBlock(sessionID, message, part, text));
    }
  }
  return blocks;
}
