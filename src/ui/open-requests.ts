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

/** Whether the host's version is at least `major.minor.patch`; undefined when
 *  it cannot be read. */
function versionAtLeast(
  ctx: Context,
  major: number,
  minor: number,
  patch: number,
): boolean | undefined {
  try {
    const version = (ctx.app as { readonly version?: unknown } | undefined)
      ?.version;
    if (typeof version !== "string") return undefined;
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
    if (match === null) return undefined;
    const [a = 0, b = 0, c = 0] = match.slice(1, 4).map(Number);
    return (
      a > major || (a === major && (b > minor || (b === minor && c >= patch)))
    );
  } catch {
    return undefined;
  }
}

/** A subagent's own view has no prompt on OpenCode before 2.3.1. */
function ordinaryLineShown(ctx: Context, sessionID: string): boolean {
  try {
    if (!ctx.data.session.get?.(sessionID)?.parentID) return true;
  } catch {
    return false;
  }
  return versionAtLeast(ctx, 2, 3, 1) === true;
}

/** OpenCode before 2.4.3 shows the first open request; with the version
 *  unknown, the first open request is assumed. */
function firstOpenRequestRule(ctx: Context): boolean {
  return versionAtLeast(ctx, 2, 4, 3) !== true;
}

export type OrdinaryLineRule = "first-open" | "prompted" | "none";

/** The rule for an ordinary question's line in this view. */
export function ordinaryLineRule(
  ctx: Context,
  sessionID: string,
): OrdinaryLineRule {
  if (!ordinaryLineShown(ctx, sessionID)) return "none";
  return firstOpenRequestRule(ctx) ? "first-open" : "prompted";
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
