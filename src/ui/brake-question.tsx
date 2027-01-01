/** @jsxImportSource @opentui/solid */

import type { Plugin } from "@opencode/plugin/tui";
import type { JSX } from "solid-js";
import { createMemo, createRoot, Show, untrack } from "solid-js";
import type { ReviewUiStatus } from "../modules/status/models/ui-protocol.ts";
import { joinPluginMessage } from "../modules/status/services/ui-status-extras.ts";
import type { ReviewTheme } from "./components.tsx";

type Context = Parameters<Plugin.Definition["setup"]>[0];
type HostSession = Context["data"]["session"];

/** Older hosts may lack any of these. */
type SessionData = Partial<Pick<HostSession, "get" | "family">> & {
  readonly permission?: Partial<Pick<HostSession["permission"], "list">>;
};

type HostPermission = NonNullable<
  ReturnType<HostSession["permission"]["list"]>
>[number];

export type OpenPermission = Pick<
  HostPermission,
  "id" | "sessionID" | "metadata" | "message"
>;

/** The open requests the host's prompt chooses from, in the host's order: those
 *  of `sessionID`, then those of the sessions below it. */
export function openRequests(
  sessionID: string,
  parentID: string | undefined,
  family: readonly string[],
  list: (sessionID: string) => readonly OpenPermission[] | undefined,
): readonly OpenPermission[] {
  const ids = parentID
    ? [sessionID]
    : [sessionID, ...family.filter((id) => id !== sessionID)];
  return ids.flatMap((id) => list(id) ?? []);
}

/** The requests the host's prompt may show now, given those it may have shown
 *  before. The host keeps the shown request while it is open, else it takes the
 *  first one. In auto-accept mode it looks only at `required` requests. A plugin
 *  cannot read that mode, so both choices stay candidates. */
export function promptedRequests(
  before: readonly OpenPermission[],
  open: readonly OpenPermission[],
): readonly OpenPermission[] {
  const required = open.filter(
    (request) => request.metadata?.required === true,
  );
  const shownIDs =
    before.length === 0 ? [undefined] : before.map((request) => request.id);
  const candidates = shownIDs.flatMap((shownID) =>
    [open, required].flatMap(
      (requests) =>
        requests.find((request) => request.id === shownID) ??
        requests.slice(0, 1),
    ),
  );
  return [...new Set(candidates)];
}

/** The reason of the plugin's own question, or nothing when the host's prompt
 *  may show a request without that reason: a missing reason is better than one
 *  above another request. */
export function brakeQuestionReason(
  prompted: readonly OpenPermission[],
  statuses: readonly ReviewUiStatus[] = [],
): string | undefined {
  const [reason, ...others] = new Set(
    prompted.map((request) => {
      const { metadata, message } = request;
      const own =
        typeof metadata?.brakeQuestion === "string" ||
        typeof metadata?.sessionQuestion === "string";
      if (own && metadata.required === true && message !== "") return message;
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
          const prompted = createMemo<readonly OpenPermission[] | undefined>(
            (before) => {
              const open = hostOpenRequests(ctx, input.sessionID);
              return open && promptedRequests(before ?? open, open);
            },
            sameStart ? [] : undefined,
          );
          return (
            <BrakeQuestionReason
              theme={theme}
              reason={brakeQuestionReason(prompted() ?? [], statuses())}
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
