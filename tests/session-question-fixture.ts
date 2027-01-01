import type {
  PolicyRule,
  ReviewerConfig,
} from "../src/kernel/reviewer-config.ts";
import { DEFAULT_RISK_POLICY } from "../src/modules/config/models/config-risk-policy.ts";
import type { LiveSettings } from "../src/modules/config/models/live-keys.ts";
import type { LiveSettingsSource } from "../src/modules/config/services/live-settings-source.ts";
import { applyEscalationDisposition } from "../src/modules/decision/escalation.ts";
import {
  STEERING_ASK_MESSAGE,
  STEERING_DENY_MESSAGE,
} from "../src/modules/review/services/steering-gate.ts";
import { config, decision } from "./helpers.ts";
import { type Asked, QuestionHost } from "./v2-brake-question-host.ts";
import {
  type FixtureOptions,
  type Input,
  lifecycle,
  type ServerFixture,
} from "./v2-server-fixture.ts";

export const MODEL_RESOURCE = "POST /api/session/ses_main/model";
export const MODEL_BODY = '{"model":{"providerID":"p","id":"m"}}';
export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const NOT_APPROVED =
  "This request was not approved. Do not try it in another form.";
export const REFUSED_BY_RULES =
  "OpenCode's own permission rules refused the question about this request, so nobody was asked. Do not try it in another form.";
export const UNANSWERED =
  "Nobody answered the question about this request within 30 minutes.";
export const CLOSED =
  "The question about this request was closed before anyone answered it.";
export const OTHER_QUESTION =
  "This request carries the ID of another question of the permission reviewer, so it was refused.";
export const NOT_CLOSED = "A session question could not be closed";
export const UNCHECKED_RULES =
  "This request was refused without a question, because your policy rules could not be checked and one of them may deny it.";
export const NOT_SHOWN =
  "The reviewer cannot see this whole request, so its approval would not count.";
const FORM_REPLY =
  "The reviewer sees the answer but not the question it belongs to, so its approval would not count.";
const AUTOMATION_RUN =
  "The reviewer cannot see what this automation does, so its approval would not count.";
export const NOT_CLEAR =
  "The reviewer would allow this, but did not find that the user clearly asked for it.";
const DEGRADED_REASON =
  "Automatic approval is disabled: the reviewer configuration is degraded (x). Fix the trusted config to restore auto-approval; restart OpenCode if approval stays off after the fix.";
export const COMMAND_NOT_APPROVED =
  "This command was not approved. Do not try it in another form.";
export const AUTOMATION_REFUSAL =
  " Denied because nobody can answer in the run of a code automation.";
export const REVIEWER_SESSION_REFUSAL =
  "Automatic reviewer sessions may not request additional permissions.";
const REVIEWER_ESCALATE = "The reviewer wants a person to decide.";
const MANUAL_ROUTE = "Declarative policy route: manual. rule says manual";
export const DENY_ROUTE = "Declarative policy route: deny. rule says deny";
export const CONNECTION_REASON =
  "permission review hook failed (Error): Connection identity mismatch";
const SESSION_REASON = "permission review hook failed (Error): no session";
const CONTEXT_REASON = "permission review hook failed (Error): no context";
export const LIVE_REASON =
  "permission review hook failed (Error): live settings unreadable";
export const STRICT = { sessionSteeringStrictness: "strict" } as const;
export const BALANCED = { sessionSteeringStrictness: "balanced" } as const;
const MESSAGE_ID = "msg_tool";
const CALL_ID = "call_1";
/** Call once at the top of each test file, as `lifecycle` registers a hook. */
export function questionLifecycle(): Omit<
  ReturnType<typeof lifecycle>,
  "start"
> & {
  asking: (
    more?: FixtureOptions,
  ) => Promise<{ host: QuestionHost; harness: ServerFixture }>;
} {
  const { start, ...rest } = lifecycle();
  return {
    ...rest,
    asking: async (
      more: FixtureOptions = {},
    ): Promise<{ host: QuestionHost; harness: ServerFixture }> => {
      const host = new QuestionHost();
      const harness = host.attach(await start(host.options(more)));
      return { host, harness };
    },
  };
}

interface ApiOptions {
  effect?: Input["effect"] | undefined;
  resource?: string | undefined;
  body?: string | null | undefined;
  code?: string | undefined;
  id?: string | undefined;
  messageID?: string | undefined;
  sessionID?: string | undefined;
}

export const UNREADABLE: LiveSettingsSource = {
  current: (): LiveSettings => {
    throw new Error("live settings unreadable");
  },
};

export const ALLOW_MEDIUM = {
  kind: "allow",
  reason: "Fixture decision",
  decision: decision("allow", { user_authorization: "medium" }),
  decisionSource: "llm-reviewer",
} as const;
const REVIEWER_ESCALATE_RESULT = {
  kind: "escalate",
  reason: REVIEWER_ESCALATE,
  decisionSource: "llm-reviewer",
} as const;
const MANUAL_RULE: PolicyRule = {
  id: "always-manual",
  source: "global",
  effect: "manual",
  reason: "rule says manual",
  when: { always: true },
};
export const NEVER_RULE: PolicyRule = {
  id: "never",
  source: "global",
  effect: "deny",
  reason: "never",
  when: { networkObserved: true },
};
export const FAILURES: readonly [string, FixtureOptions, string][] = [
  ["connectionError", { connectionError: true }, CONNECTION_REASON],
  ["sessionError", { sessionError: new Error("no session") }, SESSION_REASON],
  ["contextError", { contextError: new Error("no context") }, CONTEXT_REASON],
  ["unreadable live settings", { liveSettings: UNREADABLE }, LIVE_REASON],
];

export function apiInput(
  harness: ServerFixture,
  options: ApiOptions = {},
): Input {
  const {
    effect = "allow",
    resource = MODEL_RESOURCE,
    body = MODEL_BODY,
    id = CALL_ID,
    messageID = MESSAGE_ID,
    sessionID = "ses_main",
  } = options;
  const space = resource.indexOf(" ");
  const method = resource.slice(0, space);
  const path = resource.slice(space + 1);
  return {
    ...harness.input(sessionID),
    agent: "build",
    action: "opencode_api",
    resources: [resource],
    metadata: {
      input: {
        method,
        url: `opencode://${path}`,
        ...(body === null || body === undefined ? {} : { body }),
      },
    },
    source: { type: "tool", messageID, id },
    effect,
  };
}

export function reviewable(
  harness: ServerFixture,
  options: ApiOptions = {},
): Input {
  const input = apiInput(harness, options);
  harness.tool("execute.before", {
    sessionID: input.sessionID,
    messageID: options.messageID ?? MESSAGE_ID,
    id: options.id ?? CALL_ID,
    input: { code: options.code ?? "return 1" },
  });
  return input;
}

export function answer(
  requestID: string,
  decision: "once" | "always" | "reject",
  message?: string,
  sessionID = "ses_main",
): Parameters<QuestionHost["reply"]>[0] {
  return {
    sessionID,
    requestID,
    decision,
    ...(message === undefined ? {} : { message }),
  };
}

export function metadata(asked: Asked | undefined): Record<string, unknown> {
  return { ...((asked?.metadata ?? {}) as unknown as Record<string, unknown>) };
}

export function requestIDFor(host: QuestionHost, resource: string): string {
  const index = host.asserted.findIndex((asked) =>
    asked.resources.includes(resource),
  );
  if (index < 0) throw new Error(`no question for ${resource}`);
  return `per_${index + 1}`;
}

export async function settled(work: Promise<void>): Promise<boolean> {
  return Promise.race([work.then(() => true), Bun.sleep(5).then(() => false)]);
}

export interface EscalationCase {
  readonly name: string;
  readonly more?: FixtureOptions;
  readonly options?: ApiOptions;
  readonly reason: string;
  readonly reviews: number;
}

export const ESCALATIONS: readonly EscalationCase[] = [
  {
    name: "cut body",
    options: { body: '{"model":"…' },
    reason: NOT_SHOWN,
    reviews: 0,
  },
  {
    name: "form reply",
    options: {
      resource: "POST /api/session/ses_main/form/form_1/reply",
      body: '{"answer":{"a":"b"}}',
    },
    reason: FORM_REPLY,
    reviews: 0,
  },
  {
    name: "automation-run",
    options: {
      resource: "POST /api/experimental/automation/aut_1/run",
      body: null,
    },
    reason: AUTOMATION_RUN,
    reviews: 0,
  },
  {
    name: "allow with medium",
    more: { result: ALLOW_MEDIUM },
    reason: NOT_CLEAR,
    reviews: 1,
  },
  {
    name: "the reviewer's escalate",
    more: { result: REVIEWER_ESCALATE_RESULT },
    reason: REVIEWER_ESCALATE,
    reviews: 1,
  },
  {
    name: "an enforced manual rule",
    more: {
      config: { enforcementMode: "enforce", policyRules: [MANUAL_RULE] },
    },
    reason: MANUAL_ROUTE,
    reviews: 0,
  },
  {
    name: "configDegraded",
    more: { config: { configDegraded: ["x"] } },
    reason: DEGRADED_REASON,
    reviews: 1,
  },
  {
    name: "connectionError",
    more: { connectionError: true },
    reason: CONNECTION_REASON,
    reviews: 0,
  },
  {
    name: "sessionError",
    more: { sessionError: new Error("no session") },
    reason: SESSION_REASON,
    reviews: 0,
  },
  {
    name: "contextError",
    more: { contextError: new Error("no context") },
    reason: CONTEXT_REASON,
    reviews: 0,
  },
  {
    name: "unreadable live settings",
    more: { liveSettings: UNREADABLE },
    reason: LIVE_REASON,
    reviews: 0,
  },
];

export const ORDINARY = ESCALATIONS.filter(
  ({ name }) =>
    name !== "form reply" &&
    name !== "automation-run" &&
    name !== "allow with medium",
);

export const DENY_MODE_CASES: readonly {
  readonly name: string;
  readonly settings: Partial<ReviewerConfig>;
  readonly more?: FixtureOptions;
  readonly reason: string;
}[] = [
  {
    name: "strict",
    settings: { sessionSteeringStrictness: "strict", escalationMode: "deny" },
    reason: STEERING_DENY_MESSAGE,
  },
  {
    name: "balanced with medium",
    settings: {
      sessionSteeringStrictness: "balanced",
      escalationMode: "deny",
    },
    more: { result: ALLOW_MEDIUM },
    reason: NOT_CLEAR,
  },
];

export const FAILED_REVIEW_CONFIG: Partial<ReviewerConfig> = {
  sessionSteeringStrictness: "balanced",
  riskPolicy: {
    ...DEFAULT_RISK_POLICY,
    onReviewerFailure: "deny",
  },
};
export const FAILED_REVIEW_RESULT = applyEscalationDisposition(
  {
    kind: "escalate",
    reason: "The reviewer failed.",
    decisionSource: "failure-safe",
  },
  config(FAILED_REVIEW_CONFIG),
  "reviewer-failure",
);

export const AUTOMATION_CASES: readonly {
  readonly name: string;
  readonly settings: Partial<ReviewerConfig>;
  readonly more?: FixtureOptions;
  readonly reason: string;
}[] = [
  {
    name: "strict",
    settings: STRICT,
    reason: STEERING_ASK_MESSAGE,
  },
  {
    name: "balanced with medium",
    settings: BALANCED,
    more: { result: ALLOW_MEDIUM },
    reason: NOT_CLEAR,
  },
  {
    name: "balanced with connectionError",
    settings: BALANCED,
    more: { connectionError: true },
    reason: CONNECTION_REASON,
  },
];
