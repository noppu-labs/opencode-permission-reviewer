import type { Plugin } from "@opencode/plugin/tui";
import type { EmergencyBrakeSettings } from "../kernel/emergency-brake-settings.ts";
import { resolveEmergencyBrake } from "../modules/config/models/config-emergency-brake.ts";
import type { PanelSettings } from "../modules/config/models/panel-keys.ts";
import { decodePanelSettings } from "../modules/config/services/panel-settings.ts";
import { ReviewerRpc } from "../modules/status/models/rpc.ts";
import type { ReviewUiState } from "../modules/status/services/ui-state.ts";
import { asObjectLike } from "../utils/is-record.ts";
import { ConfigNotices } from "./config-notices.ts";
import { manualToast } from "./manual-toast.ts";
import { type Connection, receive, release } from "./review-connection.ts";
import { isSnapshot, ReviewStore } from "./review-store.ts";
import { readStatusField } from "./server-status-read.ts";

type Context = Parameters<Plugin.Definition["setup"]>[0];

/** The reviewer's status for one directory, kept in sync over the read-only
 *  reviewer RPC: a snapshot, then revisioned update events. */
interface ReviewFeed {
  readonly directory: string | undefined;
  readonly state: ReviewUiState;
  /** The server's config warnings for the current directory. */
  readonly notices: ConfigNotices;
  /** The emergency brake settings the server reports now; undefined without a
   *  directory, on any error, or from a server that predates the field. */
  brakeSettings(): Promise<EmergencyBrakeSettings | undefined>;
  /** Whether the server can ask the user about a brake rule; undefined on
   *  any error, from a server that predates the field, or without a directory. */
  brakeAsk(): Promise<boolean | undefined>;
  /** The panel settings the server reports now; undefined without a
   *  directory, on any error, or from a server that predates or garbles the
   *  field. */
  panelSettings(): Promise<PanelSettings | undefined>;
  connect(): Promise<void>;
  /** Switches to another directory with an empty state, and reconnects. */
  retarget(directory: string | undefined): void;
  /** Expires overdue reviews (dropping the connection) and dismisses old results. */
  sweep(): void;
  stop(): void;
}

export function createReviewFeed(
  ctx: Context,
  changed: () => void,
): ReviewFeed {
  let directory = ctx.location?.directory;
  const rpc = ctx.client.rpc(ReviewerRpc);
  const notices = new ConfigNotices((toast) => ctx.ui.toast.show(toast));
  const store = new ReviewStore((status) =>
    ctx.ui.toast.show(
      manualToast(
        status,
        "The host requires your decision.",
        notices.reasoningModel,
      ),
    ),
  );
  // Read once per connection; a failed call leaves the notices as they are.
  const refreshNotices = async (connection: Connection): Promise<void> => {
    const { directory: target, controller: owner } = connection;
    const applied = await notices.refresh(
      () =>
        rpc.status(
          {},
          { location: { directory: target }, signal: owner.signal },
        ),
      owner.signal,
    );
    if (applied) changed();
  };
  let stopped = false;
  let controller: AbortController | undefined;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  const owns = (current: AbortController): boolean =>
    controller === current && !stopped;
  const update = (value: unknown, owner: AbortController): void => {
    if (owner !== controller || owner.signal.aborted) return;
    const outcome = store.accept(value, directory);
    if (outcome === "foreign") owner.abort();
    if (outcome === "applied") changed();
  };
  // Unknown means the UI lacks authoritative state, never human approval.
  const disconnect = (current: AbortController): void => {
    if (!owns(current)) return;
    store.markDisconnected();
    changed();
  };
  const listen = async (connection: Connection): Promise<void> => {
    for await (const event of rpc.events.subscribe("review.updated", {
      signal: connection.controller.signal,
    }))
      receive(event, connection, update);
  };
  // Applies the snapshot; false when the connection was dropped meanwhile.
  const applySnapshot = (value: unknown, connection: Connection): boolean => {
    const snapshot = asObjectLike(value);
    if (!isSnapshot(snapshot, connection.directory))
      throw new Error("Invalid reviewer snapshot");
    if (connection.controller.signal.aborted) return false;
    store.load(snapshot);
    release(connection, update);
    changed();
    return true;
  };
  // Drops the current connection and opens a new one when there is a directory.
  const open = (): Connection | undefined => {
    controller?.abort();
    clearTimeout(reconnect);
    if (!directory || stopped) return;
    controller = new AbortController();
    return { controller, directory, loading: true, buffered: [] };
  };
  const retry = (): void => {
    void connect();
  };
  const connect = async (): Promise<void> => {
    const connection = open();
    if (!connection) return;
    const current = connection.controller;
    const stream = listen(connection);
    void stream.catch(() => {});
    void refreshNotices(connection);
    try {
      const snapshot = await rpc.snapshot(
        {},
        {
          location: { directory: connection.directory },
          signal: current.signal,
        },
      );
      if (!applySnapshot(snapshot, connection)) return;
      await stream;
      disconnect(current);
    } catch {
      disconnect(current);
    } finally {
      current.abort();
      await stream.catch(() => {});
      if (owns(current)) reconnect = setTimeout(retry, 1000);
    }
  };
  return {
    get directory(): string | undefined {
      return directory;
    },
    get state(): ReviewUiState {
      return store.state;
    },
    get notices(): ConfigNotices {
      return notices;
    },
    brakeSettings: (): Promise<EmergencyBrakeSettings | undefined> =>
      readStatusField(rpc, directory, (status) =>
        "emergencyBrake" in status
          ? resolveEmergencyBrake(status.emergencyBrake).settings
          : undefined,
      ),
    brakeAsk: (): Promise<boolean | undefined> =>
      readStatusField(rpc, directory, (status) =>
        "brakeAsk" in status && typeof status.brakeAsk === "boolean"
          ? status.brakeAsk
          : undefined,
      ),
    panelSettings: (): Promise<PanelSettings | undefined> =>
      readStatusField(rpc, directory, (status) =>
        "settings" in status ? decodePanelSettings(status.settings) : undefined,
      ),
    connect,
    retarget: (next: string | undefined): void => {
      directory = next;
      store.reset();
      notices.reset();
      changed();
      void connect();
    },
    sweep: (): void => {
      const expired = store.state.expire();
      if (expired.length) controller?.abort();
      if (expired.length || store.state.dismissResults().length) changed();
    },
    stop: (): void => {
      stopped = true;
      controller?.abort();
      clearTimeout(reconnect);
    },
  };
}
