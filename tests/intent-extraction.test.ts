import { describe, expect, test } from "bun:test";
import type { SessionLineage } from "../src/kernel/actor-context-types.ts";
import { DEFAULT_CONFIG } from "../src/modules/config/services/config.ts";
import type { ContextReader } from "../src/modules/context/ports.ts";
import { resolveActorContext } from "../src/modules/context/services/actor-resolver.ts";
import { normalizeMessages } from "../src/modules/context/services/prompt/context.ts";
import { request } from "./helpers.ts";
import { block, text, user } from "./intent-builders.ts";
import {
  CURRENT,
  fakeReader,
  lineage,
  PARENT,
  resolve,
} from "./intent-fixtures.ts";

function withoutOrigin({
  origin: _origin,
  ...rest
}: SessionLineage): SessionLineage {
  return rest;
}

describe("resolveIntent — the current session", () => {
  test("a human root keeps its own user text as direct intent", async () => {
    const { reader, calls } = fakeReader({}, {});
    const current = [
      user("u1", [text("First goal")], 10),
      { info: { id: "a1", role: "assistant" }, parts: [text("Reply")] },
      user("u2", [text("Injected", { synthetic: true }), text("Second")], 30),
      user("u3", [text("  Magic Compact: anything")], 40),
      user("u4", [text("Ignored", { ignored: true }), text(" Third ")], 20),
      user("u5", [text("   "), text("You have 12 weighted tokens left")]),
      ...normalizeMessages([
        {
          info: { id: 7, role: "user", time: { created: "late" } },
          parts: [text("Untimed")],
        },
      ]),
    ];
    const result = await resolve(
      reader,
      current,
      lineage("human-root", [{ sessionID: CURRENT }]),
    );
    const second = block(CURRENT, "u2", "user", "Second", "session-api", 30);
    const local = [
      block(CURRENT, "u1", "user", "First goal", "session-api", 10),
      second,
      block(CURRENT, "u4", "user", " Third ", "session-api", 20),
      block(CURRENT, "", "user", "Untimed", "session-api"),
    ];
    expect(result).toStrictEqual({
      directUserIntent: local,
      delegatedTask: [],
      localSessionIntent: local,
      conflictingInstructions: [],
      latestExplicitAuthorization: second,
      completeness: "complete",
    });
    expect(result.directUserIntent).toBe(result.localSessionIntent);
    expect(calls).toEqual([]);
  });

  test("the latest authorization falls back to the last block, and ties keep the earliest", async () => {
    const { reader } = fakeReader({}, {});
    const root = lineage("human-root", [{ sessionID: CURRENT }]);
    const untimed = await resolve(
      reader,
      [user("u1", [text("one")]), user("u2", [text("two")])],
      root,
    );
    expect(untimed.latestExplicitAuthorization?.messageID).toBe("u2");
    const tied = await resolve(
      reader,
      [
        user("u1", [text("one")], 5),
        user("u2", [text("two")], 5),
        user("u3", [text("three")]),
      ],
      root,
    );
    expect(tied.latestExplicitAuthorization?.messageID).toBe("u1");
  });

  test("an unknown origin relabels the local blocks as unknown and unavailable", async () => {
    const { reader, calls } = fakeReader({}, {});
    const result = await resolve(
      reader,
      [user("u1", [text("Do it")], 3)],
      lineage("unknown", [{ sessionID: CURRENT }]),
    );
    expect(result).toStrictEqual({
      directUserIntent: [],
      delegatedTask: [],
      localSessionIntent: [
        {
          ...block(CURRENT, "u1", "user", "Do it", "session-api", 3),
          actor: "unknown",
          provenance: {
            value: "intent",
            source: "unavailable",
            confidence: "unknown",
          },
        },
      ],
      conflictingInstructions: [],
      completeness: "partial",
      reasons: [
        "delegated session: no human-authored user messages exist in this session chain window",
      ],
    });
    expect(calls).toEqual([]);
  });

  test("a missing origin is treated as delegated", async () => {
    const { reader } = fakeReader({}, {});
    const result = await resolve(
      reader,
      [user("u1", [text("Brief")])],
      withoutOrigin(lineage("delegated", [{ sessionID: CURRENT }])),
    );
    expect(result.localSessionIntent).toStrictEqual([
      block(CURRENT, "u1", "assistant", "Brief", "parent-session"),
    ]);
    expect(result.completeness).toBe("partial");
  });

  test("with no messages a human root and a delegated session report insufficient", async () => {
    const { reader } = fakeReader({}, {});
    const human = await resolve(
      reader,
      [],
      lineage("human-root", [{ sessionID: CURRENT }]),
    );
    expect(human.completeness).toBe("insufficient");
    expect(human.reasons).toEqual(["no direct user intent recovered"]);
    const orphan = await resolve(
      reader,
      [],
      lineage(
        "delegated",
        [{ sessionID: CURRENT, parentID: "ses_gone" }],
        ["ses_gone"],
      ),
    );
    expect(orphan).toStrictEqual({
      directUserIntent: [],
      delegatedTask: [],
      localSessionIntent: [],
      conflictingInstructions: [],
      completeness: "insufficient",
      reasons: [
        "missing parents: ses_gone",
        "delegated session: no human-authored user messages exist in this session chain window",
      ],
    });
  });
});

describe("context hardening batch 12", () => {
  const lines = async (
    texts: string[],
  ): Promise<Awaited<ReturnType<typeof resolve>>> => {
    const { reader } = fakeReader({}, {});
    const message = user(
      "u1",
      texts.map((value) => text(value)),
      10,
    );
    return resolve(
      reader,
      [message],
      lineage("human-root", [{ sessionID: CURRENT }]),
    );
  };

  test.each([
    "magic compact: compaction in progress...",
    "  MAGIC COMPACT: history compressed",
    "Magic Compact: anything at all",
    "you have 12 weighted tokens left",
  ])("selects the human line, not part %#", async (value) => {
    const result = await lines([value, "Real human line"]);
    const human = block(
      CURRENT,
      "u1",
      "user",
      "Real human line",
      "session-api",
      10,
    );
    expect(result.directUserIntent).toStrictEqual([human]);
    expect(result.latestExplicitAuthorization).toStrictEqual(human);
  });

  test.each([
    "magic compact: compaction in progress...",
    "you have 12 weighted tokens left",
  ])("yields no intent from the lone part %#", async (value) => {
    const result = await lines([value]);
    expect(result.directUserIntent).toStrictEqual([]);
    expect(result.latestExplicitAuthorization).toBeUndefined();
  });

  test.each([
    "Please explain what Magic Compact: means here",
    "Note that you have 5 weighted tokens left over",
  ])("selects message %# as human text", async (value) => {
    const result = await lines([value]);
    expect(result.latestExplicitAuthorization?.text).toBe(value);
  });
});

describe("context hardening batch 16", () => {
  test("user text that begins with the host compaction prefix is treated as host-authored", async () => {
    const { reader } = fakeReader({}, {});
    const message = user(
      "u1",
      [text("magic compact: a note the user typed")],
      10,
    );
    const result = await resolve(
      reader,
      [message],
      lineage("human-root", [{ sessionID: CURRENT }]),
    );
    expect(result.directUserIntent).toStrictEqual([]);
    expect(result.latestExplicitAuthorization).toBeUndefined();
  });
});

describe("resolveActorContext — a malformed parent message", () => {
  const taskMessage = {
    info: { id: "task", role: "assistant" },
    parts: [
      {
        type: "tool",
        tool: "task",
        state: {
          input: { prompt: "Run the probe." },
          metadata: { sessionId: CURRENT },
        },
      },
    ],
  };

  function parentReader(
    parentMessages: unknown[],
    parentIntent: unknown[],
  ): ContextReader {
    const sessions: Record<string, Record<string, unknown>> = {
      [CURRENT]: { id: CURRENT, parentID: PARENT },
      [PARENT]: { id: PARENT },
    };
    return {
      messages: async (
        sessionID: string,
        _directory: string,
        limit: number,
      ): Promise<unknown> =>
        sessionID === PARENT ? parentMessages.slice(-limit) : [],
      intentMessages: async (
        sessionID: string,
        _directory: string,
        limit: number,
      ): Promise<unknown> =>
        sessionID === PARENT ? parentIntent.slice(-limit) : [],
      session: async (sessionID: string): Promise<unknown> =>
        sessions[sessionID] ?? null,
    };
  }

  function parentMessages(broken: unknown): unknown[] {
    return [
      user("goal", [text("Parent goal")], 1),
      taskMessage,
      broken,
      ...Array.from({ length: 20 }, (_, index) => ({
        info: { id: `later_${index}`, role: "assistant" },
        parts: [],
      })),
    ];
  }

  test.each([
    ["without parts", { info: { id: "broken", role: "assistant" } }],
    [
      "with an empty part",
      { info: { id: "broken", role: "assistant" }, parts: [null] },
    ],
  ])(
    "keeps origin, user words and task beside a message %s",
    async (_name, broken) => {
      const resolved = await resolveActorContext(
        request({ sessionID: CURRENT }),
        [],
        parentReader(parentMessages(broken), [
          user("goal", [text("Parent goal")], 1),
        ]),
        "/repo",
        DEFAULT_CONFIG,
      );
      expect(resolved.lineage.origin).toBe("delegated");
      expect(resolved.intent.directUserIntent.map((b) => b.text)).toEqual([
        "Parent goal",
      ]);
      expect(resolved.intent.delegatedTask.map((b) => b.text)).toEqual([
        "Run the probe.",
      ]);
    },
  );
});
