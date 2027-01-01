// The V2 server's state for one setup: the loaded config and its services,
// the pending reviews, the retained tool inputs, and the notifications and UI
// statuses the hooks share.
import { randomUUID } from "node:crypto";
import type { Plugin } from "@opencode/plugin";
import type { PermissionEvaluation } from "@opencode/plugin/promise/permission";
import type { ReviewerConfig } from "../../../kernel/reviewer-config.ts";
import { createAuditWriter } from "../../../modules/audit/services/audit.ts";
import type { BrakeSettingsSource } from "../../../modules/config/services/brake-settings-source.ts";
import type { LiveSettingsSource } from "../../../modules/config/services/live-settings-source.ts";
import type { loadResolvedConfig } from "../../../modules/config/services/loader.ts";
import { isSystemOneReviewerModel } from "../../../modules/config/services/reviewer-model.ts";
import type { ReviewEnvelope } from "../../../modules/context/models/review-envelope.ts";
import { ScriptAnalysisRegistry } from "../../../modules/evidence/ssh/verified-ssh-script.ts";
import type { NormalizedReviewRequest } from "../../../modules/review/models/contracts.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import type { ReviewUiStatus } from "../../../modules/status/models/ui-protocol.ts";
import type { Logger } from "../../../utils/logger.ts";
import type { V2ReviewBackend } from "./backend-factory.ts";
import type { resolveV2Host } from "./connection.ts";
import { V2AskDecisions } from "./event-codec.ts";
import { canAskBrake } from "./server-brake-host.ts";
import type { BrakeQuestion } from "./server-brake-registry.ts";
import { KnownStarts } from "./session-start.ts";
import type { UserMessageLog } from "./user-message-log.ts";
import { createUserMessageLog } from "./user-message-log-factory.ts";

export type Context = Parameters<Plugin.Plugin["setup"]>[0];
// biome-ignore lint/performance/noBarrelFile: re-exported with the server state it belongs to
export { canAskBrake } from "./server-brake-host.ts";

type Config = ReturnType<typeof loadResolvedConfig>;

/** Runs `run` after `ms`; the returned function cancels it. */
export interface ServerClock {
  after(ms: number, run: () => void): () => void;
}

export interface ServerServices {
  /** The timers of the plugin's own questions; the runtime's own when absent. */
  clock?: ServerClock;
  loadConfig: typeof loadResolvedConfig;
  connect: typeof resolveV2Host;
  createBackend(context: Context, config: Config): V2ReviewBackend;
  brakeSettings(): BrakeSettingsSource;
  /** Called before the startup load, so the watched files are keyed first. */
  liveSettings(context: Context, startup: () => Config): LiveSettingsSource;
}

export interface PendingReview {
  attempt: ReviewAttempt;
  sessionID: string;
  work?: Promise<void>;
}

/** One permission evaluation under review and what it has gathered so far. */
export interface ReviewRun {
  readonly input: PermissionEvaluation;
  readonly attempt: ReviewAttempt;
  readonly budget: number;
  readonly config: ReviewerConfig;
  readonly configHash: string;
  /** Set when the review config could not be built; the review then fails safe. */
  readonly setupError?: unknown;
  /** The message another plugin left on this `ask`, cleaned for display;
   *  never part of the prompt. */
  readonly pluginQuestion?: string;
  actionSnapshot?: string;
  normalized?: NormalizedReviewRequest;
  envelope?: ReviewEnvelope;
  /** The question of the plugin, brake or session, that the review ended in; it
   *  resolves when the request has its final effect. */
  question?: Promise<void>;
}

export interface ServerState {
  readonly ctx: Context;
  readonly services: ServerServices;
  readonly directory: string;
  readonly config: Config;
  readonly systemOneReviewer: boolean;
  readonly brakeSettings: BrakeSettingsSource;
  readonly canAskBrake: boolean;
  readonly brakeQuestions: Map<string, BrakeQuestion>;
  readonly liveSettings: LiveSettingsSource;
  readonly generation: string;
  readonly identity: string;
  readonly backend: V2ReviewBackend;
  readonly scriptRegistry: ScriptAnalysisRegistry;
  readonly knownStarts: KnownStarts;
  readonly askDecisions: V2AskDecisions | undefined;
  /** Unset where no review reads it. */
  readonly userMessages: UserMessageLog | undefined;
  readonly requests: Map<string, PendingReview>;
  readonly tools: Map<string, { input: unknown }>;
  readonly notifications: Set<Promise<unknown>>;
  readonly statuses: Map<string, ReviewUiStatus>;
  revision: number;
  disposed: boolean;
  cleanupStarted: boolean;
  eventStreamHealthy: boolean;
  connectionState: "not-probed" | "verified" | "failed";
  readonly subscription: AbortController;
  readonly log: Logger;
  readonly audit: ReturnType<typeof createAuditWriter>;
  readonly registrations: Array<{ dispose(): Promise<void> }>;
}

export function createServerState(
  ctx: Context,
  services: ServerServices,
): ServerState {
  const directory = ctx.location.directory;
  const liveSettings = services.liveSettings(ctx, () => config);
  const config = services.loadConfig(ctx.options, directory, "unknown");
  const systemOneReviewer = isSystemOneReviewerModel(
    config.model,
    config.systemOneProvider,
  );
  const generation = randomUUID();
  const identity = randomUUID();
  const backend = services.createBackend(ctx, config);
  const scriptRegistry = new ScriptAnalysisRegistry();
  const knownStarts = new KnownStarts();
  const askDecisions = config.askDecisions ? new V2AskDecisions() : undefined;
  const log = (message: string, details?: unknown): void =>
    console.error(`[opencode-permission-reviewer] ${message}`, details ?? "");
  return {
    ctx,
    services,
    directory,
    config,
    systemOneReviewer,
    brakeSettings: services.brakeSettings(),
    canAskBrake: canAskBrake(ctx),
    brakeQuestions: new Map(),
    liveSettings,
    generation,
    identity,
    backend,
    scriptRegistry,
    knownStarts,
    askDecisions,
    userMessages: createUserMessageLog({
      storage: ctx.storage,
      directory,
      session: (sessionID: string) => ctx.session.get({ sessionID }),
      context: (sessionID: string) => ctx.session.context({ sessionID }),
      log,
    }),
    requests: new Map(),
    tools: new Map(),
    notifications: new Set(),
    statuses: new Map(),
    revision: 0,
    disposed: false,
    cleanupStarted: false,
    eventStreamHealthy: true,
    connectionState: "not-probed",
    subscription: new AbortController(),
    log,
    audit: createAuditWriter(config, log),
    registrations: [],
  };
}
