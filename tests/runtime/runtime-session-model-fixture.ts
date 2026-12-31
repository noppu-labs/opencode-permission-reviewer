import type { ClientResponse } from "../../src/adapters/opencode/types.ts";
import {
  MODEL_DEFAULT_VARIANT,
  type ReviewerConfig,
  SESSION_MODEL,
} from "../../src/kernel/reviewer-config.ts";
import type { ReviewAuditRecord } from "../../src/modules/audit/models/audit-record.ts";
import type { SessionRef } from "../../src/modules/review/services/main-session-model.ts";
import type { ReviewUiStatus } from "../../src/modules/status/models/ui-protocol.ts";
import { decision, MockClient, runtime } from "../helpers.ts";

export const A = "fixture/model-a";
export const B = "fixture/model-b";
export const SESSION = {
  model: SESSION_MODEL,
  variant: MODEL_DEFAULT_VARIANT,
} as const;

export interface ModelSpec {
  model: string;
  context?: number;
  tools?: boolean;
  variants?: readonly string[];
}

export interface SessionSpec extends Omit<SessionRef, "fork"> {
  agent?: string;
}

export function providerPayload(specs: readonly ModelSpec[]): unknown {
  const providers = new Map<string, Record<string, unknown>>();
  for (const spec of specs) {
    const slash = spec.model.indexOf("/");
    const provider = spec.model.slice(0, slash);
    const id = spec.model.slice(slash + 1);
    const models = providers.get(provider) ?? {};
    const entry: Record<string, unknown> = {};
    if (spec.context !== undefined) entry.limit = { context: spec.context };
    if (spec.tools !== undefined) entry.capabilities = { toolcall: spec.tools };
    if (spec.variants !== undefined)
      entry.variants = Object.fromEntries(
        spec.variants.map((variant) => [variant, {}]),
      );
    models[id] = entry;
    providers.set(provider, models);
  }
  return {
    providers: [...providers].map(([id, models]) => ({ id, models })),
  };
}

export function installProviders(
  client: MockClient,
  specs: readonly ModelSpec[],
): { calls: () => number } {
  let calls = 0;
  Object.assign(client, {
    config: {
      providers: async () => {
        calls += 1;
        return { data: providerPayload(specs) };
      },
    },
  });
  return { calls: () => calls };
}

export function installSessions(
  client: MockClient,
  sessions: Record<string, SessionSpec>,
): { calls: () => number } {
  let calls = 0;
  client.session.get = async (
    options: unknown,
  ): Promise<ClientResponse<unknown>> => {
    calls += 1;
    const id = (options as { path: { id: string } }).path.id;
    const spec = sessions[id];
    if (spec === undefined) return { error: { message: "not found" } };
    const slash = spec.model?.indexOf("/") ?? -1;
    return {
      data: {
        id,
        ...(spec.parentID === undefined ? {} : { parentID: spec.parentID }),
        ...(spec.agent === undefined ? {} : { agent: spec.agent }),
        ...(spec.model === undefined || slash <= 0
          ? {}
          : {
              model: {
                providerID: spec.model.slice(0, slash),
                id: spec.model.slice(slash + 1),
              },
            }),
      },
    };
  };
  return { calls: () => calls };
}

function installAgents(
  client: MockClient,
  agents: Array<{ name: string; mode: string }>,
): { calls: () => number } {
  let calls = 0;
  Object.assign(client, {
    app: {
      agents: async (): Promise<ClientResponse<unknown>> => {
        calls += 1;
        return { data: agents };
      },
    },
  });
  return { calls: () => calls };
}

export function allowBoth(client: MockClient): void {
  client.nextStructured = decision("allow");
  client.nextText = JSON.stringify(decision("allow"));
  client.promptImpl = async (
    options: unknown,
  ): Promise<ClientResponse<Record<string, unknown>>> => {
    const body = (options as { body?: { format?: { type?: string } } }).body;
    if (body?.format?.type === "text")
      return {
        data: {
          info: { id: "msg_review", role: "assistant" },
          parts: [{ type: "text", text: client.nextText ?? "" }],
        },
      };
    return { data: { info: { structured: client.nextStructured } } };
  };
}

export function defaultSpecs(): ModelSpec[] {
  return [A, B].map((model) => ({
    model,
    tools: true,
    variants: ["low", "high", "max"],
  }));
}

export function setup(
  options: {
    model?: string;
    sessions?: Record<string, SessionSpec>;
    specs?: readonly ModelSpec[];
    overrides?: Partial<ReviewerConfig>;
    agents?: Array<{ name: string; mode: string }>;
  } = {},
): {
  client: MockClient;
  harness: ReturnType<typeof runtime>;
  sessions: Record<string, SessionSpec>;
  providers: () => number;
  agents: () => number;
} {
  const client = new MockClient();
  const sessions = options.sessions ?? {
    ses_main: { model: options.model ?? A },
  };
  installSessions(client, sessions);
  const providerCounter = installProviders(
    client,
    options.specs ?? defaultSpecs(),
  );
  const agentCounter = installAgents(client, options.agents ?? []);
  allowBoth(client);
  const harness = runtime(client, { ...SESSION, ...options.overrides });
  return {
    client,
    harness,
    sessions,
    providers: providerCounter.calls,
    agents: agentCounter.calls,
  };
}

export function promptBody(
  client: MockClient,
  index = 0,
): Record<string, unknown> {
  return (client.prompts[index] as { body: Record<string, unknown> }).body;
}

export function promptModel(client: MockClient, index = 0): string {
  const model = promptBody(client, index).model as {
    providerID: string;
    modelID: string;
  };
  return `${model.providerID}/${model.modelID}`;
}

export function promptTextOf(client: MockClient, index = 0): string {
  const body = promptBody(client, index) as {
    parts: Array<{ type: string; text: string }>;
    system?: string;
  };
  return body.parts[0]?.text ?? "";
}

export function systemTextOf(client: MockClient, index = 0): string {
  const body = promptBody(client, index) as { system?: string };
  return body.system ?? "";
}

export function lastStatus(client: MockClient): ReviewUiStatus | undefined {
  return client.uiStatuses.at(-1);
}

export function lastAudit(
  harness: ReturnType<typeof runtime>,
): ReviewAuditRecord | undefined {
  return harness.ctx.auditRecords.at(-1);
}
