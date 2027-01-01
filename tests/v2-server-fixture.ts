// The V2 server harness: a fake plugin context and services around
// setupWithServices, with handles to drive host events, tool hooks and reviews.
import { afterEach, spyOn } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client";
import type { normalizeV2Permission } from "../src/adapters/opencode/v2/permission-codec.ts";
import { setupWithServices } from "../src/adapters/opencode/v2/server.ts";
import type {
  Context,
  ServerClock,
} from "../src/adapters/opencode/v2/server-state.ts";
import { DEFAULT_EMERGENCY_BRAKE } from "../src/kernel/emergency-brake-settings.ts";
import type { HandoffInfo, OnHandoff } from "../src/kernel/review-handoff.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import { liveSettingsOf } from "../src/modules/config/models/live-keys.ts";
import type { BrakeSettingsSource } from "../src/modules/config/services/brake-settings-source.ts";
import type { LiveSettingsSource } from "../src/modules/config/services/live-settings-source.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import type { ReviewerModelFacts } from "../src/modules/review/services/model-window.ts";
import type { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import type { ReviewUiStatus } from "../src/modules/status/models/ui-protocol.ts";
import { config, decision, defined } from "./helpers.ts";
import { hostEventStream } from "./v2-host-event-stream.ts";

export type Input = Parameters<typeof normalizeV2Permission>[0] & {
  message?: string;
};
type HostPermission = Context["permission"];
type ServerRpc = {
  identity(): Promise<string>;
  status(): Promise<Record<string, unknown>>;
  snapshot(): Promise<{ reviews: ReviewUiStatus[] }>;
};
export interface ServerFixture {
  evaluate: (value: Input) => Promise<void>;
  input: (sessionID?: string) => Input;
  rpc: ServerRpc;
  directory: string;
  reviews: () => number;
  /** Resolves once the backend has started `count` reviews. */
  started: (count: number) => Promise<void>;
  registrationDisposals: () => number;
  storedKeys: () => string[];
  endEvents: () => void;
  event: (sessionID: string, location?: string) => void;
  send: (event: unknown) => void;
  queuedEvents: () => number;
  failEvents: (error: Error) => void;
  tool: (name: string, event: unknown) => void;
  dispose: () => Promise<void>;
  records: () => Promise<Record<string, unknown>[]>;
  cleanup: () => Promise<void>;
}

export interface SessionOverride {
  model?: string;
  parentID?: string;
  /** The messages the host reports for this session. */
  context?: unknown[];
}

export interface FixtureOptions {
  result?: ReviewExecutionResult;
  /** Replaces the fake backend's review result. */
  review?: (
    evidence: ReviewEnvelope,
    attempt: ReviewAttempt,
  ) => Promise<ReviewExecutionResult>;
  delay?: Promise<void>;
  connectionError?: boolean;
  /** Makes the host's session context read fail. */
  contextError?: Error;
  /** Replaces the messages of the session context. */
  context?: unknown[];
  /** Replaces the plugin's own read of the session context. */
  sessionContext?: () => Promise<unknown[]>;
  /** The parent session of the fixture's session, when it is a child. */
  parentID?: string;
  /** Replaces the plugin's own location; the temporary directory still holds the audit log. */
  location?: string;
  budget?: number;
  hostVersion?: string;
  config?: Partial<ReviewerConfig>;
  emit?: (name: string, payload: unknown) => Promise<void>;
  inspect?: (evidence: ReviewEnvelope) => void;
  /** Announced through the hook before the fake backend returns. */
  handoff?: HandoffInfo;
  backendDispose?: () => Promise<void>;
  /** Replaces the live settings, which otherwise stay those of the startup config. */
  liveSettings?: LiveSettingsSource;
  /** Makes the backend fail after `delay`. */
  fail?: Error;
  /** Replaces the fixed default-settings source, so no test reads ~/.config. */
  brakeSettings?: BrakeSettingsSource;
  /** The host's `permission.assert`, absent on hosts that do not have it. */
  assert?: HostPermission["assert"];
  /** The host's open permission requests, as `permission.list` gives them. */
  list?: (input: { sessionID: string }) => Promise<unknown[]>;
  reply?: HostPermission["reply"];
  /** Replaces the timers of the brake's question. */
  clock?: ServerClock;
  /** Makes the plugin's session lookup fail. */
  sessionError?: Error;
  /** Sessions the fixture's backend owns as reviewer sessions. */
  owns?: (sessionID: string) => boolean;
  /** The model `ses_main` runs on, as `provider/model`; without it the host
   *  reports no model for the session. */
  sessionModel?: string;
  /** What the host reports for single sessions. A field left out falls back to
   *  `sessionModel`, `parentID` or `context`. */
  sessions?: Record<string, SessionOverride>;
  /** The model facts the fake backend offers for a model. */
  modelFacts?: (model: string) => Promise<ReviewerModelFacts | undefined>;
}

function signal(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** The `model` a host reports for a session, from `provider/model`. */
export function sessionModelField(model: string): {
  id: string;
  providerID: string;
} {
  const slash = model.indexOf("/");
  return {
    providerID: model.slice(0, slash),
    id: model.slice(slash + 1),
  };
}

export async function fixture(
  options: FixtureOptions = {},
): Promise<ServerFixture> {
  const temporary = await mkdtemp(join(tmpdir(), "reviewer-server-contract-"));
  const directory = options.location ?? temporary;
  const auditPath = join(temporary, "audit.jsonl");
  const modelFacts = options.modelFacts;
  let evaluate!: (input: Input) => Promise<void>;
  let rpc!: ServerRpc;
  const events = hostEventStream();
  const starts = Array.from({ length: 512 }, signal);
  let reviews = 0;
  let registrationDisposals = 0;
  const toolHooks = new Map<string, (event: unknown) => void>();
  const stored = new Map<string, unknown>();
  const storage = {
    get: async (key: string): Promise<unknown> => stored.get(key),
    set: async (key: string, value: unknown): Promise<void> => {
      stored.set(key, structuredClone(value));
    },
    remove: async (key: string): Promise<void> => {
      stored.delete(key);
    },
  };
  const sessionOf = (sessionID: string): SessionOverride | undefined =>
    options.sessions?.[sessionID];
  const modelOf = (sessionID: string): string | undefined =>
    sessionOf(sessionID)?.model ?? options.sessionModel;
  const parentOf = (sessionID: string): string | undefined =>
    sessionOf(sessionID)?.parentID ?? options.parentID;
  const messages = (sessionID?: string): unknown[] =>
    (sessionID === undefined ? undefined : sessionOf(sessionID)?.context) ??
    options.context ?? [
      {
        type: "user",
        id: "msg_user",
        text: "Run printf safe",
        time: { created: 2 },
      },
    ];
  const registration = (): { dispose: () => Promise<void> } => ({
    dispose: async (): Promise<void> => {
      registrationDisposals++;
    },
  });
  const ctx = {
    app: { version: options.hostVersion ?? "2.0.22" },
    options: {},
    location: { directory, project: { directory } },
    rpc: {
      register: async (_definition: unknown, handlers: typeof rpc) => {
        rpc = handlers;
        return {
          events: { emit: options.emit ?? (async (): Promise<void> => {}) },
          ...registration(),
        };
      },
    },
    tool: {
      hook: async (name: string, callback: (event: unknown) => void) => {
        toolHooks.set(name, callback);
        return registration();
      },
    },
    permission: {
      ...(options.assert === undefined ? {} : { assert: options.assert }),
      list: options.list ?? (async (): Promise<unknown[]> => []),
      reply: options.reply ?? (async (): Promise<void> => {}),
      hook: async (_name: string, callback: typeof evaluate) => {
        evaluate = callback;
        return registration();
      },
    },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => {
        if (options.sessionError) throw options.sessionError;
        const model = modelOf(sessionID);
        const parentID = parentOf(sessionID);
        return {
          id: sessionID,
          location: { directory },
          time: { created: 1 },
          ...(model === undefined ? {} : { model: sessionModelField(model) }),
          ...(parentID === undefined ? {} : { parentID }),
        };
      },
      context: async ({
        sessionID,
      }: {
        sessionID: string;
      }): Promise<unknown[]> => {
        if (options.sessionContext) return options.sessionContext();
        return messages(sessionID);
      },
    },
    storage,
    event: { subscribe: events.subscribe },
  } as unknown as Parameters<typeof setupWithServices>[0];
  const client = {
    session: {
      get: ctx.session.get,
      context: async ({
        sessionID,
      }: {
        sessionID: string;
      }): Promise<unknown[]> => {
        if (options.contextError) throw options.contextError;
        return messages(sessionID);
      },
    },
  } as unknown as OpenCodeClient;
  const dispose = await setupWithServices(ctx, {
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    loadConfig: () =>
      config({
        audit: true,
        auditPath,
        reviewBudgetMs: options.budget ?? 5000,
        ...options.config,
      }),
    liveSettings: (_context: unknown, startup: () => ReviewerConfig) =>
      options.liveSettings ?? {
        current: () => liveSettingsOf(startup()),
      },
    brakeSettings: () =>
      options.brakeSettings ?? { current: () => DEFAULT_EMERGENCY_BRAKE },
    connect: async () => {
      if (options.connectionError)
        throw new Error("Connection identity mismatch");
      return client;
    },
    createBackend: () => ({
      owns: options.owns ?? ((): boolean => false),
      ...(modelFacts === undefined
        ? {}
        : {
            modelFacts: (
              _client: unknown,
              _attempt: unknown,
              model: string,
            ): Promise<ReviewerModelFacts | undefined> => modelFacts(model),
          }),
      waitForIdle: async () => {},
      dispose: options.backendDispose ?? (async () => {}),
      review: async (
        evidence: ReviewEnvelope,
        attempt: ReviewAttempt,
        _client: OpenCodeClient,
        onHandoff?: OnHandoff,
      ) => {
        starts[reviews]?.resolve();
        reviews++;
        options.inspect?.(evidence);
        if (options.handoff) onHandoff?.(options.handoff);
        await options.delay;
        if (options.fail) throw options.fail;
        if (options.review) return options.review(evidence, attempt);
        return (
          options.result ?? {
            kind: "allow",
            reason: "Fixture decision",
            decision: decision("allow"),
            decisionSource: "llm-reviewer",
          }
        );
      },
    }),
  });
  const input = (sessionID = "ses_main"): Input => ({
    action: "shell",
    resources: ["printf *"],
    metadata: { command: "printf safe" },
    sessionID,
    effect: "ask",
  });
  return {
    evaluate: (value: Input): Promise<void> => evaluate(value),
    input,
    rpc,
    directory,
    reviews: (): number => reviews,
    started: (count: number): Promise<void> =>
      defined(starts[count - 1], "review start").promise,
    registrationDisposals: (): number => registrationDisposals,
    storedKeys: (): string[] => [...stored.keys()],
    endEvents: events.end,
    event: (sessionID: string, location = directory): void =>
      events.push({
        type: "session.execution.interrupted",
        data: { sessionID },
        location: { directory: location },
      } as OpenCodeEvent),
    send: (event: unknown): void => events.push(event as OpenCodeEvent),
    queuedEvents: events.queued,
    failEvents: events.fail,
    tool: (name: string, event: unknown): void => toolHooks.get(name)?.(event),
    dispose,
    records: async (): Promise<Record<string, unknown>[]> =>
      (await readFile(auditPath, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    cleanup: async (): Promise<void> => {
      await dispose();
      await rm(temporary, { recursive: true, force: true });
    },
  };
}

/** Starts a review on the default input and waits until the backend holds it. */
export async function pendingReview(
  harness: ServerFixture,
): Promise<{ input: Input; work: Promise<void> }> {
  const input = harness.input();
  const work = harness.evaluate(input);
  await harness.started(1);
  return { input, work };
}

/** Per-test harness bookkeeping for a test file: harnesses it starts, review
 *  delays it holds and console spies it installs are released after each test. */
export function lifecycle(): {
  start: (options?: FixtureOptions) => Promise<ServerFixture>;
  held: () => Promise<void>;
  release: () => void;
  quietErrors: () => ReturnType<typeof spyOn<Console, "error">>;
} {
  const harnesses: ServerFixture[] = [];
  const releases: Array<() => void> = [];
  const restores: Array<() => void> = [];
  const release = (): void =>
    releases.splice(0).forEach((done) => {
      done();
    });
  afterEach(async () => {
    release();
    await Promise.all(harnesses.splice(0).map((harness) => harness.cleanup()));
    restores.splice(0).forEach((restore) => {
      restore();
    });
  });
  return {
    start: async (options: FixtureOptions = {}): Promise<ServerFixture> => {
      const harness = await fixture(options);
      harnesses.push(harness);
      return harness;
    },
    held: (): Promise<void> =>
      new Promise<void>((resolve) => {
        releases.push(resolve);
      }),
    release,
    quietErrors: (): ReturnType<typeof spyOn<Console, "error">> => {
      const errors = spyOn(console, "error").mockImplementation(() => {});
      restores.push(() => errors.mockRestore());
      return errors;
    },
  };
}
