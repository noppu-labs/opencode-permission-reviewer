// Whether the host's stored tool call shows the command the brake judged: the
// terminal then shows that command for the question's own request.
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import { isRecord } from "../../../utils/is-record.ts";
import { withTimeout } from "../../../utils/with-timeout.ts";
import type { ContextMessage } from "./host-api.ts";
import type { ServerState } from "./server-state.ts";

const SHOWN_CALL_TIMEOUT_MS = 2000;
type AssistantPart = Extract<
  ContextMessage,
  { type: "assistant" }
>["content"][number];

function showsCall(
  part: AssistantPart,
  callID: string,
  command: string,
): boolean {
  if (part.type !== "tool" || part.id !== callID) return false;
  const { state } = part;
  if (!isRecord(state) || state.status === "streaming") return false;
  return isRecord(state.input) && state.input.command === command;
}

export async function hostShowsCommand(
  server: Pick<ServerState, "ctx">,
  input: PermissionEvaluation,
  command: string,
): Promise<boolean> {
  try {
    if (input.action !== "shell" || input.source === undefined) return false;
    const { source } = input;
    const [session, messages] = await withTimeout(
      Promise.all([
        server.ctx.session.get({ sessionID: input.sessionID }),
        server.ctx.session.context({ sessionID: input.sessionID }),
      ]),
      SHOWN_CALL_TIMEOUT_MS,
    );
    // The parent's terminal may not hold a sub-agent's messages.
    if (!isRecord(session) || session.parentID) return false;
    if (!Array.isArray(messages)) return false;
    return messages.some((message) => {
      if (
        !isRecord(message) ||
        message.type !== "assistant" ||
        message.id !== source.messageID
      )
        return false;
      return (
        Array.isArray(message.content) &&
        message.content.some(
          (part) => isRecord(part) && showsCall(part, source.id, command),
        )
      );
    });
  } catch {
    return false;
  }
}
