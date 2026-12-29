// Delegated tasks: the subtask, task-tool and subagent-tool parts of a parent
// session that started or continued this session, as intent blocks.

import type { IntentBlock } from "../../../kernel/actor-context-types.ts";
import { asObjectLike } from "../../../utils/is-record.ts";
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
  const metadata = asObjectLike(state?.metadata);
  return (
    typeof metadata?.sessionId === "string" &&
    metadata.sessionId !== childSessionID
  );
}

function callInput(
  state: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  return asObjectLike(state?.input);
}

/** Whether a V2 subagent state names a known child and only this child: the
 *  host-stamped `metadata.sessionID` once the call has settled, and the
 *  follow-up `input.sessionID` while running or completed. For an error only
 *  `metadata.sessionID` counts, and an empty `input.sessionID` is absent. A
 *  call with no known child id is not attributed. A follow-up that still waits
 *  for the user's answer is `running` with `metadata: {}` and cannot be told
 *  apart from a delivered one. */
function targetsChild(
  state: Record<string, unknown> | undefined,
  childSessionID: string,
): boolean {
  const metadata = asObjectLike(state?.metadata);
  const input = callInput(state);
  const metadataID =
    typeof metadata?.sessionID === "string" && metadata.sessionID !== ""
      ? metadata.sessionID
      : undefined;
  if (state?.status === "error") return metadataID === childSessionID;
  const inputID =
    typeof input?.sessionID === "string" && input.sessionID !== ""
      ? input.sessionID
      : undefined;
  const ids = [metadataID, inputID].filter(
    (id): id is string => id !== undefined,
  );
  return ids.length > 0 && ids.every((id) => id === childSessionID);
}

function delegatedTaskText(
  part: Record<string, unknown>,
  childSessionID: string,
): string | undefined {
  const isSubtask = part.type === "subtask";
  const tool = part.type === "tool" ? part.tool : undefined;
  const isTaskTool = tool === "task";
  const isSubagentTool = tool === "subagent";
  if (!isSubtask && !isTaskTool && !isSubagentTool) return undefined;
  const state = isSubtask ? undefined : asObjectLike(part.state);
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

/** A delegation recorded as a subtask, V1 `task` or V2 `subagent` part in a
 *  parent session. V1 `task` records the child id in `state.metadata.sessionId`;
 *  when present, only THIS session's delegation is recorded. V2 `subagent`
 *  requires a matching known child id, so sibling and unattributable calls are
 *  not recorded. */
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
