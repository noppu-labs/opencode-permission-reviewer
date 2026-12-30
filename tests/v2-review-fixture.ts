// A V2 reviewer backend over a stub client: the host loads the isolation
// bootstrap on its first plugin listing, and every client call is recorded.
import { afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { OpenCodeClient } from "@opencode/client";
import type { Plugin } from "@opencode/plugin";
import type { V2HostApi } from "../src/adapters/opencode/v2/host-api.ts";
import { createInProcessHost } from "../src/adapters/opencode/v2/in-process-host.ts";
import { V2ReviewerBackend } from "../src/adapters/opencode/v2/reviewer-backend.ts";
import { withAbort } from "../src/adapters/opencode/v2/with-abort.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../src/kernel/reviewer-config.ts";
import type { LiveKey } from "../src/modules/config/models/live-keys.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import type { ReviewerModelFacts } from "../src/modules/review/services/model-window.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import type { ReviewOptions } from "../src/modules/reviewer/ports.ts";
import { config, decision, request } from "./helpers.ts";

type Context = Parameters<Plugin.Plugin["setup"]>[0];
type Registration = { dispose(): Promise<void> };
export type StubInput = { sessionID?: string } & Record<string, unknown>;
export type Stub = (
  input: StubInput,
  options?: { signal?: AbortSignal },
) => Promise<unknown>;
export const TOOL = "permission_reviewer_result";

const registered = async (): Promise<Registration> => ({
  dispose: async (): Promise<void> => {},
});

export const returns =
  (value: unknown): Stub =>
  async (): Promise<unknown> =>
    value;

interface RetryEvent {
  sessionID: string;
  error?: unknown;
  decision?: unknown;
}

interface HttpRequestEvent {
  sessionID: string;
  model: { id: string; providerID: string };
  request: unknown;
}

/** The hooks the reviewer registers in its isolated location. */
interface ReviewHost {
  tool: {
    input: { parse(value: unknown): unknown };
    execute(value: unknown, event: { sessionID: string }): Promise<unknown>;
  };
  context(event: {
    sessionID: string;
    system: unknown[];
    messages: unknown[];
    tools: Record<string, unknown>;
  }): Promise<void>;
  retry(event: RetryEvent): void;
  httpRequest(event: HttpRequestEvent): void;
  toolHook(event: { sessionID: string; tool: string }): void;
  toolAfter(event: {
    sessionID: string;
    tool: string;
    status: "completed" | "error";
    input: unknown;
  }): void;
}

export interface V2ReviewFixture {
  backend: V2ReviewerBackend;
  client: V2HostApi;
  host: ReviewHost;
  stubs: Record<string, Stub>;
  calls: Array<[string, unknown]>;
  interrupts: StubInput[];
  review: (
    attempt?: ReviewAttempt,
    options?: ReviewOptions,
  ) => Promise<ReviewExecutionResult>;
  modelFacts: (
    attempt?: ReviewAttempt,
    model?: string,
  ) => Promise<ReviewerModelFacts | undefined>;
}

const scratchBases: string[] = [];
/** Scratch base for a reviewer location, so no test writes under the real home. */
export function scratchBase(): string {
  const base = mkdtempSync(join(tmpdir(), "reviewer-isolated-v2-test-"));
  scratchBases.push(base);
  return base;
}

const backends: V2ReviewerBackend[] = [];
/** Call once at the top of each test file: a hook registered while a shared module
 *  loads belongs only to the first file that imports it. */
export function cleanUpV2ReviewFixtures(): void {
  afterEach(async () => {
    await Promise.allSettled(
      backends.splice(0).map((backend) => backend.dispose()),
    );
    for (const base of scratchBases.splice(0))
      rmSync(base, { recursive: true, force: true });
  });
}

export const reviewUser = {
  type: "user",
  id: "inbox_review",
  text: "evidence",
} as const;

export const assistantMessage = (
  content: unknown[] = [],
  error?: Record<string, unknown>,
): Record<string, unknown> => ({
  type: "assistant",
  id: "reply",
  content,
  ...(error === undefined ? {} : { finish: "error", error }),
});

export const idleMessage = (
  outcome: "succeeded" | "failed" | "interrupted",
  error?: Record<string, unknown>,
): Record<string, unknown> => ({
  type: "idle",
  id: "turn",
  outcome,
  ...(error === undefined ? {} : { error }),
});

export const capturesDecision =
  (run: V2ReviewFixture, outcome: "allow" | "deny"): Stub =>
  async (input: StubInput): Promise<unknown> => {
    await run.host.tool.execute(decision(outcome), {
      sessionID: `${input.sessionID}`,
    });
    return { id: "inbox_review" };
  };

/** The context reply to a review prompt: the admitted user message, then `content`. */
export const answer = (...content: unknown[]): unknown[] => [
  { type: "user", id: "inbox_review", text: "evidence" },
  { type: "assistant", id: "reply", content },
];

export const completed = (name = TOOL, status = "completed"): unknown => ({
  type: "tool",
  id: `call_${status}`,
  name,
  state: { status },
});

export const noCapture = returns({ id: "inbox_review" });

export const AMBIGUOUS_OUTPUT =
  "Reviewer returned missing, invalid, or ambiguous output.";

export const unreadableAssistant = assistantMessage([], {
  type: "provider.invalid-output",
  message: "unreadable output",
});

const interrupted = (
  content: unknown[],
  error?: Record<string, unknown>,
): unknown[] => [
  reviewUser,
  assistantMessage(content, error),
  idleMessage("interrupted"),
];
export const incompleteInterrupted = interrupted([completed(TOOL, "error")], {
  type: "aborted",
  message: "The turn was aborted",
});
export const completedInterrupted = interrupted([completed()]);

export const refreshFailed = idleMessage("failed", {
  type: "provider.auth",
  message: "Token refresh failed",
});

export function v2ReviewFixture(
  overrides: Partial<ReviewerConfig> = {},
  liveKeys?: readonly LiveKey[],
  { inProcess }: { inProcess?: boolean } = {},
): V2ReviewFixture {
  const host = {} as ReviewHost;
  const calls: Array<[string, unknown]> = [];
  const interrupts: StubInput[] = [];
  const loaded = new Map<string, Promise<string>>();
  const ctx = {
    tool: {
      transform: (
        add: (editor: { add(tool: ReviewHost["tool"]): void }) => void,
      ): Promise<Registration> => {
        add({
          add: (tool: ReviewHost["tool"]): void => {
            host.tool = tool;
          },
        });
        return registered();
      },
      hook: (
        name: string,
        hook: ReviewHost["toolHook"] | ReviewHost["toolAfter"],
      ): Promise<Registration> => {
        if (name === "execute.before")
          host.toolHook = hook as ReviewHost["toolHook"];
        else if (name === "execute.after")
          host.toolAfter = hook as ReviewHost["toolAfter"];
        else throw new Error(`Unexpected tool hook: ${name}`);
        return registered();
      },
    },
    session: {
      hook: (
        name: string,
        hook:
          | ReviewHost["context"]
          | ReviewHost["retry"]
          | ReviewHost["httpRequest"],
      ): Promise<Registration> => {
        if (name === "context") host.context = hook as ReviewHost["context"];
        else if (name === "retry") host.retry = hook as ReviewHost["retry"];
        else if (name === "http.request")
          host.httpRequest = hook as ReviewHost["httpRequest"];
        else throw new Error(`Unexpected session hook: ${name}`);
        return registered();
      },
      interrupt: async (input: StubInput): Promise<unknown> => {
        interrupts.push(input);
        const stub = stubs["session.interrupt"];
        if (!stub) throw new Error("fixture has no session.interrupt stub");
        return stub(input);
      },
    },
    mcp: { transform: registered },
  };
  const load = async (directory: string): Promise<string> => {
    const plugin = await import(pathToFileURL(`${directory}/index.js`).href);
    await plugin.default.setup({ ...ctx, location: { directory } });
    return plugin.default.id;
  };
  const stubs: Record<string, Stub> = {
    "plugin.list": async (input: StubInput): Promise<unknown> => {
      const { directory } = input.location as { directory: string };
      loaded.set(directory, loaded.get(directory) ?? load(directory));
      const id = await loaded.get(directory);
      return {
        data: [{ id, source: { type: "local" }, state: { status: "active" } }],
      };
    },
    "mcp.list": async (input: StubInput): Promise<unknown> => ({
      location: input.location,
      data: [],
    }),
    "model.list": returns({
      data: [
        {
          providerID: "fixture",
          id: "reviewer",
          capabilities: { tools: true },
          variants: [{ id: "max" }],
        },
      ],
    }),
    "session.create": async (input: StubInput): Promise<unknown> => ({
      id: input.id,
      location: input.location,
    }),
    "session.prompt": async (input: StubInput): Promise<unknown> => {
      await host.tool.execute(decision("allow"), {
        sessionID: `${input.sessionID}`,
      });
      return { id: "inbox_review" };
    },
    "session.wait": returns(undefined),
    "session.context": returns(answer(completed())),
    "session.interrupt": returns(undefined),
    "session.remove": returns(undefined),
    "session.get": (): Promise<never> =>
      Promise.reject({ _tag: "SessionNotFoundError" }),
  };
  const client: Record<string, Record<string, Stub>> = {};
  for (const name of Object.keys(stubs)) {
    const [group = "", method = ""] = name.split(".");
    client[group] ??= {};
    client[group][method] = (
      input: StubInput,
      options?: { signal?: AbortSignal },
    ): Promise<unknown> => {
      calls.push([name, input]);
      return (stubs[name] as Stub)(input, options);
    };
  }
  const startupConfig = config({
    model: "fixture/reviewer",
    variant: "max",
    ...overrides,
  });
  const backend = new V2ReviewerBackend(
    ctx as unknown as Context,
    startupConfig,
    scratchBase(),
    ...(liveKeys ? [liveKeys] : []),
  );
  backends.push(backend);
  const envelope: ReviewEnvelope = {
    request: request(),
    directory: "/workspace/operational",
    worktree: "/workspace/operational",
    transcript: "Run printf safe",
    intentHistory: "Run printf safe",
    enrichment: "",
    sshAudit: [],
  };
  const hostClient = inProcess
    ? {
        ...createInProcessHost(client as unknown as Context),
        model: {
          list: (
            input: StubInput,
            options?: { signal?: AbortSignal },
          ): Promise<unknown> => {
            const list = client.model?.list;
            if (!list) throw new Error("fixture has no model.list stub");
            const signal = options?.signal;
            const pending = list(input);
            return signal ? withAbort(pending, signal) : pending;
          },
        },
        plugin: client.plugin,
      }
    : client;
  return {
    backend,
    client: hostClient as unknown as V2HostApi,
    host,
    stubs,
    calls,
    interrupts,
    review: (
      attempt = new ReviewAttempt("generation_fixture", 5000),
      options?: ReviewOptions,
    ): Promise<ReviewExecutionResult> =>
      backend.review(
        envelope,
        attempt,
        hostClient as unknown as OpenCodeClient,
        undefined,
        { ...options, config: options?.config ?? startupConfig },
      ),
    modelFacts: (
      attempt = new ReviewAttempt("generation_fixture", 5000),
      model = startupConfig.model,
    ): Promise<ReviewerModelFacts | undefined> =>
      backend.modelFacts(
        hostClient as unknown as OpenCodeClient,
        attempt,
        model,
      ),
  };
}
