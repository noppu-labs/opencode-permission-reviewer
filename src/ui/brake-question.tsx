/** @jsxImportSource @opentui/solid */

import type { Plugin } from "@opencode/plugin/tui";
import type { JSX } from "solid-js";
import { createMemo, createRoot, Show, untrack } from "solid-js";
import type { ReviewUiStatus } from "../modules/status/models/ui-protocol.ts";
import { joinPluginMessage } from "../modules/status/services/plugin-message.ts";
import type { ReviewTheme } from "./components.tsx";
import {
  type OpenPermission,
  type OrdinaryLineRule,
  openRequests,
  ordinaryLineRule,
  promptedRequests,
} from "./open-requests.ts";

type Context = Parameters<Plugin.Definition["setup"]>[0];
type HostSession = Context["data"]["session"];

/** Older hosts may lack any of these. */
type SessionData = Partial<Pick<HostSession, "get" | "family">> & {
  readonly permission?: Partial<Pick<HostSession["permission"], "list">>;
};

/** The line above the host's prompt: the reason of the plugin's own question, or
 *  our reason and another plugin's message on an ordinary one. Nothing when the
 *  prompt may show a request without that line: a missing line is better than one
 *  above another request. */
export function brakeQuestionReason(
  prompted: readonly OpenPermission[],
  statuses: readonly ReviewUiStatus[] = [],
  open: readonly OpenPermission[] = prompted,
  ordinaryRule: OrdinaryLineRule = "first-open",
): string | undefined {
  const ownQuestion = (request: OpenPermission): boolean =>
    typeof request.metadata?.brakeQuestion === "string" ||
    typeof request.metadata?.sessionQuestion === "string" ||
    typeof request.metadata?.pluginQuestion === "string";
  const line = (request: OpenPermission): string | undefined => {
    const { metadata, message } = request;
    if (ownQuestion(request) && metadata?.required === true && message !== "")
      return message;
    const status = statuses.find(
      (status) =>
        status.phase === "manual" &&
        status.sessionID === request.sessionID &&
        status.pluginMessage !== undefined &&
        joinPluginMessage(status.reason ?? "", status.pluginMessage) ===
          message,
    );
    return status?.pluginMessage === undefined
      ? undefined
      : joinPluginMessage(status.reason ?? "", status.pluginMessage, 300);
  };
  const firstOpen = ordinaryRule === "first-open" ? open[0] : undefined;
  const first = firstOpen === undefined ? undefined : line(firstOpen);
  const [reason, ...others] = new Set(
    prompted.map((request) => {
      const value = line(request);
      if (ownQuestion(request)) return value;
      if (ordinaryRule === "prompted") return value;
      // OpenCode before 2.4.3 always shows the first open request.
      return ordinaryRule === "first-open" && value === first
        ? value
        : undefined;
    }),
  );
  return others.length === 0 ? reason : undefined;
}

/** `undefined` when the host's data cannot be read. */
function hostOpenRequests(
  ctx: Context,
  sessionID: string,
): readonly OpenPermission[] | undefined {
  try {
    const { session }: { readonly session?: SessionData } = ctx.data;
    const permission = session?.permission;
    if (typeof permission?.list !== "function") return undefined;
    return openRequests(
      sessionID,
      session?.get?.(sessionID)?.parentID,
      session?.family?.(sessionID) ?? [],
      (id) => permission.list?.(id),
    );
  } catch {
    return undefined;
  }
}

interface OpenedSession {
  readonly sessionID: string | undefined;
  /** The host draws the session view, with this plugin's line in it, at once. */
  readonly drawnAtOnce: boolean;
}

/** The session route as it was opened last; a new object for each opening. The
 *  host may have chosen a request before the plugin's line is there when the
 *  route is older than the plugin or the session's info is still loading. */
function openedSession(ctx: Context, before?: OpenedSession): OpenedSession {
  try {
    const route = ctx.ui.router.current();
    const sessionID = route.type === "session" ? route.sessionID : undefined;
    if (before !== undefined && before.sessionID === sessionID) return before;
    const loaded =
      sessionID !== undefined &&
      untrack(() => ctx.data.session.get(sessionID)) !== undefined;
    return { sessionID, drawnAtOnce: before !== undefined && loaded };
  } catch {
    return { sessionID: undefined, drawnAtOnce: false };
  }
}

function BrakeQuestionReason(props: {
  theme: () => ReviewTheme;
  reason: string | undefined;
}): JSX.Element {
  return (
    <Show when={props.reason} keyed>
      {(reason: string) => (
        <box paddingLeft={1} paddingRight={1} flexShrink={0}>
          <text fg={props.theme().warning} wrapMode="word">
            {reason}
          </text>
        </box>
      )}
    </Show>
  );
}

export function registerBrakeQuestionReason(
  ctx: Context,
  theme: () => ReviewTheme,
  statuses: () => readonly ReviewUiStatus[] = () => [],
): () => void {
  return createRoot((dispose) => {
    const opened = createMemo<OpenedSession>((before) =>
      openedSession(ctx, before),
    );
    let lastDrawn: OpenedSession | undefined;
    try {
      const remove = ctx.ui.slot({
        append: "session.composer.top",
        render: (input: { readonly sessionID: string }) => {
          const session = untrack(opened);
          const sameStart =
            session.drawnAtOnce &&
            session !== lastDrawn &&
            session.sessionID === untrack(() => input.sessionID);
          lastDrawn = session;
          // A memo of the slot, as the host's choice is one of the session view:
          // both run once per change of the lists, and both end with the view.
          const view = createMemo<
            | {
                readonly open: readonly OpenPermission[];
                readonly prompted: readonly OpenPermission[];
              }
            | undefined
          >(
            (before) => {
              const open = hostOpenRequests(ctx, input.sessionID);
              if (open === undefined) return undefined;
              return {
                open,
                prompted: promptedRequests(before?.prompted ?? open, open),
              };
            },
            sameStart ? { open: [], prompted: [] } : undefined,
          );
          return (
            <BrakeQuestionReason
              theme={theme}
              reason={brakeQuestionReason(
                view()?.prompted ?? [],
                statuses(),
                view()?.open ?? [],
                ordinaryLineRule(ctx, input.sessionID),
              )}
            />
          );
        },
      });
      return () => {
        remove();
        dispose();
      };
    } catch {
      dispose();
      return () => {};
    }
  });
}
