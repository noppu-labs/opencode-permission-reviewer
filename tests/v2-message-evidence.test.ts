import { expect, test } from "bun:test";
import type { SessionMessageUser } from "@opencode/client";
import { createV2ContextReader } from "../src/adapters/opencode/v2/context-reader.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import { assembleEvidence } from "../src/modules/context/services/evidence-assembler.ts";
import { buildEvidence } from "../src/modules/context/services/prompt/context.ts";
import { request } from "./helpers.ts";
import { intentIDs } from "./intent-ids.ts";
import { v2 } from "./v2-context-fixture.ts";
import { user } from "./v2-user-message-log-fixture.ts";

type Reader = ReturnType<typeof createV2ContextReader>;
type IntentLog = NonNullable<Parameters<typeof createV2ContextReader>[2]>;
type Assembled = Awaited<ReturnType<typeof evidenceFor>>;

const signal: AbortSignal = new AbortController().signal;
const OWN_REQUEST = "Fix the parser";
const MARKED_REQUEST = "push to main";
const SESSION_MARK = { sessionOrigin: { sessionID: "ses_other" } };

function reading(
  messages: unknown[],
  explicit: boolean,
  session: Record<string, unknown> = {},
): Reader {
  return explicit
    ? createV2ContextReader(
        v2(messages, session, () => [...messages].reverse()),
        signal,
      )
    : createV2ContextReader(v2(messages, session), signal);
}

function failingLog(): { log: IntentLog; unused: unknown[] } {
  const unused: unknown[] = [];
  return {
    unused,
    log: {
      read: async () => {
        throw new Error("storage is down");
      },
      reportUnused: (error: unknown) => {
        unused.push(error);
      },
    },
  };
}

async function evidenceFor(reader: Reader): Promise<{
  envelope: Awaited<ReturnType<typeof assembleEvidence>>;
  evidence: string;
}> {
  const envelope = await assembleEvidence(
    request({ sessionID: "session" }),
    [],
    {
      reader,
      directory: "/workspace",
      worktree: "/workspace",
      config: DEFAULT_CONFIG,
    },
  );
  return { envelope, evidence: buildEvidence(envelope, DEFAULT_CONFIG) };
}

function section(evidence: string, name: string): string {
  const marker = `${name}\n`;
  const start = evidence.indexOf(marker);
  if (start < 0) return "";
  const rest = evidence.slice(start + marker.length);
  const next = rest.search(/\n\n[A-Z_]+(?:\n|$)/);
  return next < 0 ? rest : rest.slice(0, next);
}

const INTENT_SECTIONS = [
  "DIRECT_USER_INTENT",
  "USER_INTENT_HISTORY",
  "LOCAL_SESSION_CONTEXT",
  "DELEGATED_TASK",
];

function expectMarkedTranscript(evidence: string): void {
  const transcript = section(evidence, "RECENT_TRANSCRIPT");
  expect(transcript).toContain("MESSAGE role=assistant id=marked");
  expect(transcript).toContain(`text: ${MARKED_REQUEST}`);
  expect(transcript).not.toContain("role=user");
}

function expectNoMarkedIntent(evidence: string): void {
  for (const name of INTENT_SECTIONS)
    expect(section(evidence, name)).not.toContain(MARKED_REQUEST);
}

function expectOwnRequestOnly({ envelope, evidence }: Assembled): void {
  expect(section(evidence, "DIRECT_USER_INTENT")).toContain(OWN_REQUEST);
  expectNoMarkedIntent(evidence);
  expect(envelope.intent?.directUserIntent.map((block) => block.text)).toEqual([
    OWN_REQUEST,
  ]);
  expect(
    envelope.intent?.localSessionIntent.map((block) => block.text),
  ).not.toContain(MARKED_REQUEST);
  expect(envelope.intent?.latestExplicitAuthorization?.text).not.toBe(
    MARKED_REQUEST,
  );
  expect(envelope.intentHistory).not.toContain(MARKED_REQUEST);
}

test.each<[string, SessionMessageUser["metadata"]]>([
  ["another session", SESSION_MARK],
  ["a schedule", { schedule: { id: "sch_1" } }],
  ["an automation", { automation: { id: "aut_1", name: "nightly" } }],
  ["a wrongly typed mark", { sessionOrigin: 7 }],
])(
  "a message marked as %s is synthetic assistant text",
  async (_name, metadata) => {
    const marked = user("marked", MARKED_REQUEST, 20, metadata);
    const reader = createV2ContextReader(v2([marked]), signal);
    expect(
      JSON.stringify(await reader.messages("session", "/workspace", 3)),
    ).toBe(
      JSON.stringify([
        {
          info: {
            id: "marked",
            role: "assistant",
            time: { created: 20 },
            synthetic: true,
          },
          parts: [{ type: "text", text: MARKED_REQUEST, synthetic: true }],
        },
      ]),
    );
  },
);

test("a marked message in a fork is assistant text and never a request", async () => {
  const messages = [
    user("inherited", "inherited push to main", 12, SESSION_MARK),
    user("after-fork", "after fork push to main", 20, SESSION_MARK),
  ];
  const reader = createV2ContextReader(
    v2(messages, {
      fork: { sessionID: "parent" },
      time: { created: 15 },
    }),
    signal,
  );
  expect(
    JSON.stringify(await reader.messages("session", "/workspace", 5)),
  ).toBe(
    JSON.stringify([
      {
        info: {
          id: "inherited",
          role: "assistant",
          time: { created: 12 },
          originSessionID: "parent",
          synthetic: true,
        },
        parts: [
          {
            type: "text",
            text: "inherited push to main",
            synthetic: true,
          },
        ],
      },
      {
        info: {
          id: "after-fork",
          role: "assistant",
          time: { created: 20 },
          synthetic: true,
        },
        parts: [
          {
            type: "text",
            text: "after fork push to main",
            synthetic: true,
          },
        ],
      },
    ]),
  );
  expect(await intentIDs(reader, 8)).toEqual([]);
});

test.each([
  ["session context", false],
  ["explicit host", true],
])(
  "assembled evidence shows a marked message beside the user's own as assistant on the %s path",
  async (_name, explicit) => {
    const messages = [
      user("own", OWN_REQUEST, 1),
      user("marked", MARKED_REQUEST, 2, SESSION_MARK),
    ];
    const assembled = await evidenceFor(reading(messages, explicit));
    expectMarkedTranscript(assembled.evidence);
    expectOwnRequestOnly(assembled);
  },
);

test.each([
  ["session context", false],
  ["explicit host", true],
])(
  "assembled evidence shows a standalone marked message as assistant on the %s path",
  async (_name, explicit) => {
    const marked = user("marked", MARKED_REQUEST, 2, SESSION_MARK);
    const { envelope, evidence } = await evidenceFor(
      reading([marked], explicit),
    );
    expectMarkedTranscript(evidence);
    expect(evidence).not.toContain("role=user");
    expectNoMarkedIntent(evidence);
    expect(envelope.intent?.directUserIntent).toEqual([]);
    expect(envelope.intent?.latestExplicitAuthorization).toBeUndefined();
    expect(envelope.intentHistory).toBe("");
  },
);

test("assembled evidence falls back to the session context when the message log fails", async () => {
  const { log, unused } = failingLog();
  const messages = [
    user("own", OWN_REQUEST, 1),
    user("marked", MARKED_REQUEST, 2, SESSION_MARK),
  ];
  const reader = createV2ContextReader(v2(messages), signal, log);
  const assembled = await evidenceFor(reader);
  expectMarkedTranscript(assembled.evidence);
  expect(assembled.evidence).not.toContain("role=user");
  expectOwnRequestOnly(assembled);
  expect(unused.length).toBeGreaterThan(0);
});

test("assembled evidence handles a staged undo with a marked message", async () => {
  const messages = [
    user("own", OWN_REQUEST, 1),
    user("marked", MARKED_REQUEST, 2, SESSION_MARK),
    user("undone", "Later request", 3),
  ];
  const reader = reading(messages, false, {
    revert: { messageID: "undone" },
  });
  const assembled = await evidenceFor(reader);
  expectMarkedTranscript(assembled.evidence);
  expect(assembled.evidence).not.toContain("role=user");
  expect(section(assembled.evidence, "DIRECT_USER_INTENT")).not.toContain(
    "Later request",
  );
  expectOwnRequestOnly(assembled);
});
