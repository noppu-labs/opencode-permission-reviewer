import type { Plugin } from "@opencode/plugin";
import type { SessionContext } from "@opencode/plugin/promise/session";
import type { ToolContext } from "@opencode/plugin/promise/tool";
import type { z } from "zod";
import { REVIEWER_SYSTEM_PROMPT } from "../../../modules/context/services/prompt/policy.ts";
import { parseDecision } from "../../../modules/decision/decision.ts";
import { countChars } from "../../../modules/decision/whole-prompt.ts";
import { labelOpenRouterRequest } from "./v2-review-attribution.ts";
import {
  type PendingGeneration,
  rejectionNote,
  resultSchema,
  TOOL,
} from "./v2-review-pending.ts";

type Context = Parameters<Plugin.Plugin["setup"]>[0];
type Sessions = Map<string, PendingGeneration>;

function captureDecision(
  pending: PendingGeneration | undefined,
  input: z.infer<typeof resultSchema>,
): { content: string } {
  if (!pending?.attempt.active() || pending.closing || !pending.structured)
    throw new Error("Not an active structured reviewer session");
  const decision = parseDecision(input);
  if (!decision) {
    // Older hosts do not report our own errors to execute.after.
    pending.rejection = rejectionNote(input);
    throw new Error("Invalid review decision");
  }
  pending.results.push(decision);
  if (pending.results.length > 1)
    throw new Error("Multiple review decisions are ambiguous");
  return {
    content: "Decision captured. Finish without further actions.",
  };
}

/** Replace a reviewer session's context with its own prompt and decision tool. */
async function isolateContext(
  ctx: Context,
  pending: PendingGeneration | undefined,
  event: SessionContext,
): Promise<void> {
  if (!pending) {
    delete event.tools[TOOL];
    return;
  }
  if (pending.closing || !pending.attempt.active())
    throw new Error("Review no longer active");
  if (pending.results.length > 0) {
    // Without the interrupt the session fails, and the TUI shows that to the user.
    await ctx.session.interrupt({ sessionID: event.sessionID });
    throw new Error("Decision captured; no further step");
  }
  const systemText =
    REVIEWER_SYSTEM_PROMPT +
    (pending.structured
      ? `\nReturn the decision using ${TOOL} exactly once, then stop.`
      : "");
  const note = pending.rejection ? `\n${pending.rejection}` : "";
  event.system = [{ type: "text", text: systemText }];
  event.messages = [
    {
      role: "user",
      content: pending.rejection
        ? [
            { type: "text", text: pending.prompt },
            { type: "text", text: note },
          ]
        : [{ type: "text", text: pending.prompt }],
    },
  ];
  pending.countedChars =
    countChars(systemText) + countChars(pending.prompt) + countChars(note);
  const definition = event.tools[TOOL];
  event.tools = pending.structured && definition ? { [TOOL]: definition } : {};
}

function guardTool(pending: PendingGeneration | undefined, tool: string): void {
  if (pending && (pending.closing || tool !== TOOL)) {
    throw new Error("Operational tools are disabled in reviewer sessions");
  }
}

// OpenCode 2.0 writes `ConnectionRefused`, later versions `ECONNREFUSED`.
const CONNECTION_REFUSED = /ECONNREFUSED|ConnectionRefused/;

function isConnectionRefused(error: {
  type: string;
  message: string;
}): boolean {
  return (
    error.type === "provider.transport" &&
    CONNECTION_REFUSED.test(error.message)
  );
}

/** Register the decision tool and the reviewer session guards; undo all on failure. */
export async function registerReviewerHooks(
  ctx: Context,
  sessions: Sessions,
): Promise<() => Promise<void>> {
  const registrations: Array<{ dispose(): Promise<void> }> = [];
  try {
    registrations.push(
      await ctx.tool.transform((editor) =>
        editor.add({
          name: TOOL,
          description:
            "Return exactly one final permission review decision matching the required schema.",
          options: { codemode: false, permission: TOOL },
          input: resultSchema,
          execute: async (
            input: z.infer<typeof resultSchema>,
            execution: ToolContext,
          ) => captureDecision(sessions.get(execution.sessionID), input),
        }),
      ),
    );
    registrations.push(
      await ctx.session.hook("context", (event) =>
        isolateContext(ctx, sessions.get(event.sessionID), event),
      ),
    );
    registrations.push(
      await ctx.session.hook("retry", (event) => {
        if (sessions.has(event.sessionID) && isConnectionRefused(event.error))
          event.decision = { retry: false };
      }),
    );
    // Only for this provider: the host sends hooked requests through an extra HTTP
    // layer, which can hide a refused connection from the retry hook above.
    registrations.push(
      await ctx.session.hook(
        "http.request",
        (event) => labelOpenRouterRequest(sessions, event),
        { providerID: "openrouter" },
      ),
    );
    registrations.push(
      await ctx.tool.hook("execute.before", (event) =>
        guardTool(sessions.get(event.sessionID), event.tool),
      ),
    );
    registrations.push(
      await ctx.tool.hook("execute.after", (event) => {
        try {
          const pending = sessions.get(event.sessionID);
          if (
            !pending?.structured ||
            event.tool !== TOOL ||
            event.status !== "error"
          )
            return;
          pending.rejection = rejectionNote(event.input);
        } catch {
          // The host cannot handle a throw from this hook, so a failed note is left out.
        }
      }),
    );
    return async (): Promise<void> => {
      await Promise.all(
        registrations.map((registration) => registration.dispose()),
      );
    };
  } catch (error) {
    await Promise.allSettled(
      registrations.map((registration) => registration.dispose()),
    );
    throw error;
  }
}
