import type { V2ReviewBackend } from "../src/adapters/opencode/v2/backend-factory.ts";
import { normalizeV2Permission } from "../src/adapters/opencode/v2/permission-codec.ts";
import { reviewConfigHash } from "../src/adapters/opencode/v2/review-config.ts";
import {
  finishReview,
  shownReviewer,
} from "../src/adapters/opencode/v2/server-review-outcome.ts";
import { reviewPorts } from "../src/adapters/opencode/v2/server-review-ports.ts";
import type { ReviewRun } from "../src/adapters/opencode/v2/server-state.ts";
import {
  publishStatus,
  type ServerRuntime,
} from "../src/adapters/opencode/v2/server-status.ts";
import { KnownStarts } from "../src/adapters/opencode/v2/session-start.ts";
import type { UserMessageLog } from "../src/adapters/opencode/v2/user-message-log.ts";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type {
  ReviewDecision,
  ReviewOutcome,
} from "../src/kernel/review-decision.ts";
import type { ReviewExecutionResult } from "../src/kernel/review-result.ts";
import {
  MODEL_DEFAULT_VARIANT,
  type ReviewerConfig,
  SESSION_MODEL,
} from "../src/kernel/reviewer-config.ts";
import type { ReviewEnvelope } from "../src/modules/context/models/review-envelope.ts";
import { ScriptAnalysisRegistry } from "../src/modules/evidence/ssh/verified-ssh-script.ts";
import type { SessionRef } from "../src/modules/review/services/main-session-model.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import { evaluateReview } from "../src/modules/review/services/review-engine.ts";
import type { ReviewUiStatus } from "../src/modules/status/models/ui-protocol.ts";
import { createServerUiStatus } from "../src/modules/status/services/ui-action-segments.ts";
import { config, decision, request } from "./helpers.ts";
import type { ModelSpec } from "./runtime/runtime-session-model-fixture.ts";
import {
  answer,
  completed,
  idleMessage,
  refreshFailed,
  reviewUser,
  type StubInput,
  TOOL,
  unreadableAssistant,
  type V2ReviewFixture,
  v2ReviewFixture,
} from "./v2-review-fixture.ts";
import { sessionModelField } from "./v2-server-fixture.ts";

export const A = "fixture/model-a";
export const B = "fixture/model-b";
export const NO_MODEL = "opencode/jev-1.13-free";
export const UNKNOWN = `This session's model is not known, so nothing reviewed this request. Write a message in your session, or set "model" in ~/.config/opencode/permission-reviewer.jsonc and restart OpenCode.`;
export const SHORTENED_REASON =
  "older messages were left out to fit the model's context window";
export const SCRIPT_ANALYSIS =
  "Runs a fixed diagnostic command without deleting files or accessing credentials.";
export const V2_ADDED_CHARS = 1_500;
export const V2_TOOL_SUFFIX =
  "\nReturn the decision using permission_reviewer_result exactly once, then stop.";
export const NEWEST = "NEWEST_MESSAGE";

export interface SessionSpec extends SessionRef {
  directory?: string;
}

type Outcome = ReviewOutcome | "hang" | "unreadable" | "serverError";

interface SentPrompt {
  sessionID: string;
  text: string;
  structured: boolean;
  system: string;
  prompt: string;
}

interface StartOptions {
  request?: Partial<PermissionRequest>;
  changedAction?: boolean;
  budgetMs?: number;
  optionsConfig?: ReviewerConfig;
}

export interface V2Harness {
  run: V2ReviewFixture;
  backend: V2ReviewBackend | undefined;
  sessions: Record<string, SessionSpec>;
  specs: ModelSpec[];
  outcome: Outcome;
  decisionOverrides?: Partial<ReviewDecision>;
  hangModelLookup?: boolean;
  closeAttempt?: "expired" | "cancelled";
  list: (call: number) => Promise<unknown> | unknown;
  created: Record<string, unknown>[];
  prompts: SentPrompt[];
  statuses: ReviewUiStatus[];
  audits: Record<string, unknown>[];
  modelLists: () => number;
  modelLookups: () => number;
  mainContext: unknown[];
  contexts: Record<string, unknown[]>;
  userMessages?: Pick<
    UserMessageLog,
    "hasLoggedMessage" | "read" | "reportUnused"
  >;
  start(options?: StartOptions): Promise<ReviewExecutionResult>;
}

export function unavailable(model: string): string {
  return `The session's model "${model}" is not available to the reviewer. If only this project sets it up, add it to your global OpenCode config.`;
}

export function systemOneByProvider(model: string): string {
  return `The session's model "${model}" counts as a System One model, because systemOneProvider names its provider without modelIDs. Set systemOneProvider.modelIDs to limit it to the decision models and restart OpenCode.`;
}

export function systemOneChatModel(model: string): string {
  return `The session's model "${model}" is a System One model, and only a chat model can review when the reviewer follows the session. Switch the session's model or set "model" in ~/.config/opencode/permission-reviewer.jsonc and restart OpenCode.`;
}

export function limitFor(tokens: number): number {
  return Math.floor(tokens * 0.75 * 3.2);
}

export function catalogModels(specs: readonly ModelSpec[]): unknown[] {
  return specs.map((spec) => {
    const { providerID, id } = sessionModelField(spec.model);
    return {
      providerID,
      id,
      ...(spec.tools === undefined
        ? {}
        : { capabilities: { tools: spec.tools } }),
      ...(spec.variants === undefined
        ? {}
        : { variants: spec.variants.map((variant) => ({ id: variant })) }),
      ...(spec.context === undefined
        ? {}
        : { limit: { context: spec.context, output: 1000 } }),
    };
  });
}

export function defaultSpecs(): ModelSpec[] {
  return [A, B].map((model) => ({
    model,
    context: 200_000,
    tools: true,
    variants: ["low", "high", "max"],
  }));
}

function defaultMainContext(): unknown[] {
  return [
    {
      type: "user",
      id: "msg_user",
      text: "Run printf safe",
      time: { created: 2 },
    },
  ];
}

export function capturedPrompt(event: {
  system: unknown[];
  messages: unknown[];
}): {
  system: string;
  prompt: string;
} {
  const system = (event.system as Array<{ text?: string }>)
    .map((part) => part.text ?? "")
    .join("");
  const messages = event.messages as Array<{
    role?: string;
    content?: unknown;
  }>;
  const prompt = messages
    .flatMap((message) => {
      if (typeof message.content === "string") return [message.content];
      if (!Array.isArray(message.content)) return [];
      return message.content.map((part) =>
        typeof part === "object" &&
        part !== null &&
        "text" in part &&
        typeof (part as { text?: unknown }).text === "string"
          ? (part as { text: string }).text
          : "",
      );
    })
    .join("\n");
  return { system, prompt };
}

export function waitForAbort(signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal === undefined) return;
    if (signal.aborted) reject(signal.reason);
    else
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
  });
}

function shortStart(model: Outcome): "allow" | "deny" | "escalate" {
  return model === "deny"
    ? "deny"
    : model === "escalate"
      ? "escalate"
      : "allow";
}

function sessionAnswer(
  sessions: Record<string, SessionSpec>,
  id: string,
  directory: string,
): unknown {
  const spec =
    sessions[id] ?? (id === "ses_main" ? sessions.ses_main : undefined);
  if (spec === undefined) throw { _tag: "SessionNotFoundError" };
  return {
    id,
    location: { directory: spec.directory ?? directory },
    time: { created: 1 },
    ...(spec.parentID === undefined ? {} : { parentID: spec.parentID }),
    ...(spec.fork === undefined
      ? {}
      : {
          fork: {
            sessionID: spec.fork,
            boundary: { type: "before", messageID: "msg_0" },
          },
        }),
    ...(spec.model === undefined
      ? {}
      : { model: sessionModelField(spec.model) }),
  };
}

interface ReviewInput {
  action: "edit" | "shell";
  sessionID: string;
  effect: "ask";
  resources: string[];
  metadata: Record<string, unknown>;
}

function reviewInput(baseRequest: PermissionRequest): {
  input: ReviewInput;
  exact: unknown;
} {
  const metadata = baseRequest.metadata;
  const action = baseRequest.permission === "edit" ? "edit" : "shell";
  const input: ReviewInput = {
    action,
    sessionID: baseRequest.sessionID,
    effect: "ask",
    resources: baseRequest.patterns,
    metadata,
  };
  const exact =
    action === "shell" && typeof metadata.command === "string"
      ? { command: metadata.command }
      : metadata;
  return { input, exact };
}

function fakeServer(args: {
  backend: V2ReviewBackend;
  settings: ReviewerConfig;
  directory: string;
  attempt: ReviewAttempt;
  state: V2Harness;
  scriptRegistry: ScriptAnalysisRegistry;
  knownStarts: KnownStarts;
}): ServerRuntime {
  const { backend, settings, directory, attempt, state } = args;
  return {
    backend,
    disposed: false,
    generation: attempt.generation,
    directory,
    config: settings,
    systemOneReviewer: false,
    ctx: {
      app: { version: "2.0.22" },
      location: { project: { directory } },
    },
    scriptRegistry: args.scriptRegistry,
    knownStarts: args.knownStarts,
    askDecisions: undefined,
    userMessages: state.userMessages,
    requests: new Map(),
    tools: new Map(),
    statuses: new Map(),
    notifications: new Set(),
    revision: 0,
    log: (): void => {},
    rpc: {
      events: {
        emit: async (
          _event: string,
          payload: { status: ReviewUiStatus },
        ): Promise<void> => {
          state.statuses.push(payload.status);
        },
      },
    },
    audit: async (record: Record<string, unknown>): Promise<void> => {
      state.audits.push(record);
    },
  } as unknown as ServerRuntime;
}

export function v2Harness(
  options: {
    config?: Partial<ReviewerConfig>;
    sessions?: Record<string, SessionSpec>;
    specs?: readonly ModelSpec[];
    directory?: string;
    backend?: V2ReviewBackend;
  } = {},
): V2Harness {
  const directory = options.directory ?? "/workspace/operational";
  const overrides = { timeoutMs: 5_000, ...options.config };
  const settings = config({
    model: SESSION_MODEL,
    variant: MODEL_DEFAULT_VARIANT,
    ...overrides,
  });
  const run = v2ReviewFixture({
    model: SESSION_MODEL,
    variant: MODEL_DEFAULT_VARIANT,
    ...overrides,
  });
  const state: V2Harness = {
    run,
    backend: options.backend,
    sessions: options.sessions ?? { ses_main: { model: A } },
    specs: [...(options.specs ?? defaultSpecs())],
    outcome: "allow",
    list: () => ({ data: catalogModels(state.specs) }),
    created: [],
    prompts: [],
    statuses: [],
    audits: [],
    mainContext: defaultMainContext(),
    contexts: {},
    modelLists: () => modelListCalls,
    modelLookups: () => modelLookupCalls,
    start: async (_options = {}) => {
      throw new Error("not ready");
    },
  };
  const scriptRegistry = new ScriptAnalysisRegistry();
  const knownStarts = new KnownStarts();
  let modelListCalls = 0;
  let modelLookupCalls = 0;
  let requestCounter = 0;
  let activeAttempt: ReviewAttempt | undefined;
  const structuredBySession = new Map<string, boolean>();
  const reviewSessionIds = new Set<string>();
  const textReplies = new Map<string, string>();
  const sessionReplies = new Map<string, unknown[]>();

  run.stubs["session.get"] = async (
    input: StubInput,
    callOptions?: { signal?: AbortSignal },
  ): Promise<unknown> => {
    const id = `${input.sessionID}`;
    const modelLookup =
      callOptions?.signal !== activeAttempt?.signal &&
      !reviewSessionIds.has(id);
    if (modelLookup) modelLookupCalls += 1;
    if (state.hangModelLookup === true && modelLookup)
      return new Promise(() => {});
    return sessionAnswer(state.sessions, id, directory);
  };

  run.stubs["session.context"] = async (input: StubInput): Promise<unknown> => {
    const id = `${input.sessionID}`;
    const custom = sessionReplies.get(id);
    if (custom !== undefined) return custom;
    const text = textReplies.get(id);
    if (text !== undefined)
      return [
        { type: "user", id: "inbox_review", text: "evidence" },
        {
          type: "assistant",
          id: "reply",
          content: [{ type: "text", text }],
        },
      ];
    if (structuredBySession.has(id)) return answer(completed());
    return state.contexts[id] ?? state.mainContext;
  };

  run.stubs["model.list"] = async (): Promise<unknown> => {
    modelListCalls += 1;
    return state.list(modelListCalls);
  };

  run.stubs["session.create"] = async (input: StubInput): Promise<unknown> => {
    const created = input as Record<string, unknown>;
    const id = `${created.id}`;
    reviewSessionIds.add(id);
    const permissions = Array.isArray(created.permissions)
      ? (created.permissions as Array<{ action?: string; effect?: string }>)
      : [];
    structuredBySession.set(
      id,
      permissions.some(
        (entry) => entry.action === TOOL && entry.effect === "allow",
      ),
    );
    state.created.push(created);
    return { id: created.id, location: created.location };
  };

  run.stubs["session.prompt"] = async (
    input: StubInput,
    callOptions?: { signal?: AbortSignal },
  ): Promise<unknown> => {
    const sessionID = `${input.sessionID}`;
    const event = {
      sessionID,
      system: ["UNTRUSTED_SYSTEM"],
      messages: ["UNTRUSTED_HISTORY"],
      tools: { [TOOL]: run.host.tool, shell: {} },
    };
    await run.host.context(event);
    const captured = capturedPrompt(event);
    state.prompts.push({
      sessionID,
      text: `${input.text ?? ""}`,
      structured: structuredBySession.get(sessionID) ?? true,
      ...captured,
    });
    if (state.closeAttempt !== undefined && activeAttempt !== undefined) {
      activeAttempt.close(state.closeAttempt);
      return waitForAbort(callOptions?.signal);
    }
    if (state.outcome === "hang") return waitForAbort(callOptions?.signal);
    if (state.outcome === "unreadable") {
      sessionReplies.set(sessionID, [
        reviewUser,
        unreadableAssistant,
        idleMessage("succeeded"),
      ]);
      return { id: "inbox_review" };
    }
    if (state.outcome === "serverError") {
      sessionReplies.set(sessionID, [reviewUser, refreshFailed]);
      return { id: "inbox_review" };
    }
    const outcome = shortStart(state.outcome);
    if ((event.tools as Record<string, unknown>)[TOOL] !== undefined) {
      await run.host.tool.execute(decision(outcome, state.decisionOverrides), {
        sessionID,
      });
      sessionReplies.delete(sessionID);
    } else {
      textReplies.set(
        sessionID,
        JSON.stringify(decision(outcome, state.decisionOverrides)),
      );
    }
    return { id: "inbox_review" };
  };

  state.start = async (
    startOptions: StartOptions = {},
  ): Promise<ReviewExecutionResult> => {
    requestCounter += 1;
    const baseRequest = request({
      id: `per_${requestCounter}`,
      ...startOptions.request,
    });
    const { input, exact } = reviewInput(baseRequest);
    const attempt = new ReviewAttempt(
      "generation_fixture",
      startOptions.budgetMs ?? 10_000,
    );
    activeAttempt = attempt;
    const permission = normalizeV2Permission(
      input,
      {
        reviewID: attempt.id,
        generation: attempt.generation,
        directory,
        hostVersion: "2.0.22",
      },
      exact,
    );
    const reviewRun: ReviewRun = {
      input: input as unknown as ReviewRun["input"],
      attempt,
      budget: startOptions.budgetMs ?? 10_000,
      config: settings,
      configHash: reviewConfigHash(settings),
      normalized: permission,
      ...(startOptions.changedAction === true
        ? { actionSnapshot: "changed-before" }
        : {}),
    };
    const backend = state.backend ?? run.backend;
    const server = fakeServer({
      backend,
      settings,
      directory,
      attempt,
      state,
      scriptRegistry,
      knownStarts,
    });
    const ports = reviewPorts(server, reviewRun, permission, run.client);
    if (startOptions.optionsConfig !== undefined) {
      const optionsConfig = startOptions.optionsConfig;
      ports.review = (
        evidence: ReviewEnvelope,
      ): Promise<ReviewExecutionResult> =>
        backend.review(evidence, attempt, run.client, undefined, {
          config: optionsConfig,
        });
    }
    await publishStatus(
      server,
      createServerUiStatus(permission.request, "reviewing", {
        ...shownReviewer(server, reviewRun),
        timeoutMs: reviewRun.budget,
      }),
    );
    const evaluated = await evaluateReview(
      permission.request,
      reviewRun.config,
      ports,
    );
    const applied = finishReview(server, reviewRun, evaluated);
    for (let round = 0; round < 4 && server.notifications.size > 0; round += 1)
      await Promise.allSettled([...server.notifications]);
    attempt.close("finished");
    return applied;
  };

  return state;
}

export function createdModel(created: Record<string, unknown>): string {
  const model = created.model as { providerID: string; id: string };
  return `${model.providerID}/${model.id}`;
}

export function longContext(): unknown[] {
  return [
    ...Array.from({ length: 8 }, (_, index) => ({
      type: "assistant",
      id: `a${index}`,
      content: [{ type: "text", text: `old ${index} ${"x".repeat(5000)}` }],
      time: { created: index + 1 },
    })),
    {
      type: "user",
      id: "user-newest",
      text: "LATEST_REQUEST",
      time: { created: 100 },
    },
    {
      type: "assistant",
      id: "newest",
      content: [{ type: "text", text: NEWEST }],
      time: { created: 101 },
    },
  ];
}
