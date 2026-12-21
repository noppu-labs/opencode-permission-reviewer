// The tool call a permission request came from, read from the transcript the assembler already fetched.

import type { PermissionRequest } from "../../../kernel/permission-request.ts";
import { asObjectLike, isRecord } from "../../../utils/is-record.ts";
import { reviewedCommand } from "../../analysis/reviewed-command.ts";
import type { MessageWithParts } from "../models/message.ts";

export interface RequestingCall {
  tool: string;
  input: Record<string, unknown>;
}

/**
 * The call named by `request.tool` (`messageID`, `callID`), or undefined when the reference is
 * missing, the call is not in the transcript, it has no string `tool`, its input is still
 * pending, or its input is not an object. `resolveCurrentActor` locates the same call but only
 * reports that it was found.
 */
export function requestingCall(
  request: PermissionRequest,
  messages: MessageWithParts[],
): RequestingCall | undefined {
  const reference = request.tool;
  if (!reference?.messageID || !reference.callID) return undefined;
  const container = messages.find((m) => m.info.id === reference.messageID);
  const part = container?.parts.find(
    (p) => p.type === "tool" && p.callID === reference.callID,
  );
  if (part === undefined || typeof part.tool !== "string") return undefined;
  const state = asObjectLike(part.state);
  if (state === undefined || state.status === "pending") return undefined;
  return isRecord(state.input)
    ? { tool: part.tool, input: state.input }
    : undefined;
}

/**
 * OpenCode V1 does not send the shell workdir with the permission request, so the stated value
 * is taken from the requesting call and carried as `metadata.toolInput.workdir`, where V2
 * requests already hold it (and where it wins over a `metadata.workdir`). The request is
 * returned as is unless it is a bash request without a `toolInput`, the call is a bash call
 * that states a non-blank workdir, the request has a command, and the call's command, when it
 * names one, is the command the reviewer reviews (`metadata.command`, else the patterns).
 */
export function withCallWorkdir(
  request: PermissionRequest,
  call: RequestingCall | undefined,
): PermissionRequest {
  if (request.permission !== "bash" || call?.tool !== "bash") return request;
  if (request.metadata.toolInput !== undefined) return request;
  const { workdir, command } = call.input;
  if (workdir === undefined) return request;
  // A blank workdir states nothing, so it must not hide a `metadata.workdir`.
  if (typeof workdir === "string" && workdir.trim() === "") return request;
  const asked = reviewedCommand(request);
  if (asked.trim() === "") return request;
  if (typeof command === "string" && command !== asked) return request;
  return {
    ...request,
    metadata: { ...request.metadata, toolInput: { workdir } },
  };
}
