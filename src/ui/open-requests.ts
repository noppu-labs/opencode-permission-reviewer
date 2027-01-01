// The host's open permission requests: which ones its prompt chooses from and
// which ones it may show now.

import type { Plugin } from "@opencode/plugin/tui";

type Context = Parameters<Plugin.Definition["setup"]>[0];
type HostSession = Context["data"]["session"];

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

/** A subagent's own view has no prompt on OpenCode before 2.3.1. */
export function ordinaryLineShown(ctx: Context, sessionID: string): boolean {
  try {
    if (!ctx.data.session.get?.(sessionID)?.parentID) return true;
    const version = (ctx.app as { readonly version?: unknown } | undefined)
      ?.version;
    if (typeof version !== "string") return false;
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
    if (match === null) return false;
    const [a = 0, b = 0, c = 0] = match.slice(1, 4).map(Number);
    return a > 2 || (a === 2 && (b > 3 || (b === 3 && c >= 1)));
  } catch {
    return false;
  }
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
