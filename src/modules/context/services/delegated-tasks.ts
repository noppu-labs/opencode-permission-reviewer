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

type DelegationKind = "this-child" | "no-child" | "other-child";

/** Whose task a part is; undefined for any other part. A V2 `subagent` part
 *  without a known child id counts as another child's. */
function delegationKind(
  part: Record<string, unknown>,
  childSessionID: string,
): DelegationKind | undefined {
  if (part.type === "subtask") return "no-child";
  if (part.type !== "tool") return undefined;
  if (part.tool === "subagent") {
    return targetsChild(asObjectLike(part.state), childSessionID)
      ? "this-child"
      : "other-child";
  }
  if (part.tool !== "task") return undefined;
  const metadata = asObjectLike(asObjectLike(part.state)?.metadata);
  if (typeof metadata?.sessionId !== "string") return "no-child";
  return metadata.sessionId === childSessionID ? "this-child" : "other-child";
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

function delegatedTaskText(part: Record<string, unknown>): string | undefined {
  const state = part.type === "subtask" ? undefined : asObjectLike(part.state);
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

function countedAt(
  kind: DelegationKind | undefined,
  index: number,
  unnamedFrom: number,
): boolean {
  if (kind === undefined || kind === "other-child") return false;
  return kind === "this-child" || index >= unnamedFrom;
}

/** A delegation recorded as a subtask, V1 `task` or V2 `subagent` part in a
 *  parent session, oldest first. A part that names this child counts anywhere
 *  in the read: a V1 `task` through `state.metadata.sessionId`, a V2
 *  `subagent` through its known child id. A `subtask`, or a V1 `task` whose
 *  child id is missing or not a string, counts only in the newest
 *  `unnamedWithin` messages. Parts that name another child, and V2 `subagent`
 *  parts without a known child id, are dropped. */
export function extractDelegatedTasks(
  messages: MessageWithParts[],
  sessionID: string,
  childSessionID: string,
  /** Parts that name no child count only in this many newest messages. */
  unnamedWithin: number,
): IntentBlock[] {
  const blocks: IntentBlock[] = [];
  const unnamedFrom = Math.max(0, messages.length - unnamedWithin);
  for (const [index, message] of messages.entries()) {
    for (const part of message.parts as Array<Record<string, unknown>>) {
      const kind = delegationKind(part, childSessionID);
      if (!countedAt(kind, index, unnamedFrom)) continue;
      const text = delegatedTaskText(part);
      if (!text?.trim()) continue;
      blocks.push(delegatedTaskBlock(sessionID, message, part, text));
    }
  }
  return blocks;
}
