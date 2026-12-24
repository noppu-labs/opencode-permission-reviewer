import { expect, test } from "bun:test";
import type { UserMessageLog } from "../src/adapters/opencode/v2/user-message-log.ts";
import {
  APPROVAL,
  approval,
  assistant,
  compacted,
  compactedAt,
  context,
  delivered,
  earlier,
  ended,
  enqueued,
  event,
  host,
  info,
  type StorageCall,
  sent,
  started,
  texts,
  undone,
  user,
  WITHDRAWAL,
  withdrawal,
  withoutLocation,
} from "./v2-user-message-log-fixture.ts";

test("a delivered message survives an observed compaction", async () => {
  const log = host().start();
  sent(log, "m1", "goal", 10);
  await log.sync(info(), context(user("m1", "goal", 10)));
  compacted(log, 20, 30);
  sent(log, "m2", "go on", 40);
  await log.sync(info(), context(compactedAt(20), user("m2", "go on", 40)));
  expect(await log.recent("s")).toEqual([
    { id: "m1", text: "goal", time: { created: 10 } },
    { id: "m2", text: "go on", time: { created: 40 } },
  ]);
});

test("a message sent between an early summary and its use is kept", async () => {
  const log = host().start();
  sent(log, "m1", "goal", 10);
  await log.sync(info(), context(user("m1", "goal", 10)));
  sent(log, "m2", "limit", 20);
  compacted(log, 30, 31);
  await log.sync(info(), context(compactedAt(30), assistant(40)));
  expect(await texts(log)).toEqual(["goal", "limit"]);
});

test("an enqueued message is not intent until delivered, and never after cancel", async () => {
  const log = host().start();
  log.observe(enqueued("m1", "first", 10));
  log.observe(enqueued("m2", "second", 11));
  expect(await texts(log)).toEqual([]);
  log.observe(delivered("m1", 12));
  log.observe(event("session.inbox.cancelled", 13, { inboxID: "m2" }));
  expect(await texts(log)).toEqual(["first"]);
});

test("a message counts from its delivery, as in the host's history", async () => {
  const log = host().start();
  log.observe(enqueued("m1", "queued", 10));
  sent(log, "m2", "steered", 20);
  log.observe(delivered("m1", 30));
  expect(await texts(log)).toEqual(["steered", "queued"]);
  log.observe(undone("m2", 40));
  expect(await texts(log)).toEqual([]);
});

test("an unobserved compaction drops older messages", async () => {
  const { start } = host();
  await earlier(start(), "m1", APPROVAL, 10);
  const log = start();
  await log.sync(info(), context(compactedAt(50), user("m3", "go on", 60)));
  expect(await texts(log)).toEqual(["go on"]);
});

test("a compaction ending in a session never synced does not cover it", async () => {
  const { start } = host();
  await earlier(start(), "m1", APPROVAL, 10);
  const log = start();
  compacted(log, 50, 55);
  await log.sync(info(), context(compactedAt(50), user("m3", "go on", 60)));
  expect(await texts(log)).toEqual(["go on"]);
});

test("a compaction that did not complete changes nothing", async () => {
  const { start } = host();
  await earlier(start(), "m1", "goal", 10);
  const log = start();
  await log.sync(
    info(),
    context(
      user("m1", "goal", 10),
      compactedAt(50, "failed"),
      compactedAt(60, "running"),
    ),
  );
  expect(await texts(log)).toEqual(["goal"]);
});

test("a covered compaction keeps older messages after a restart", async () => {
  const { start } = host();
  const first = start();
  sent(first, "m1", "goal", 10);
  await first.sync(info(), context(user("m1", "goal", 10)));
  compacted(first, 30, 31);
  await first.recent("s");
  const log = start();
  await log.sync(info(), context(compactedAt(30), user("m2", "go on", 40)));
  expect(await texts(log)).toEqual(["goal", "go on"]);
});

test("an undo removes that message and later ones; an unknown point clears the session", async () => {
  const log = host().start();
  sent(log, "m1", "goal", 10);
  sent(log, "m2", APPROVAL, 20);
  sent(log, "m3", "go on", 30);
  log.observe(undone("m2", 40));
  expect(await texts(log)).toEqual(["goal"]);
  log.observe(undone("elsewhere", 50));
  expect(await texts(log)).toEqual([]);
});

test("an undo nobody observed takes the message and what came before it", async () => {
  const { start } = host();
  const first = start();
  sent(first, "m1", APPROVAL, 10);
  await first.sync(info(), context(approval));
  compacted(first, 20, 21);
  sent(first, "m2", "and to the fork", 30);
  await first.recent("s");
  const log = start();
  await log.sync(info(), context(compactedAt(20), user("m3", "go on", 40)));
  expect(await texts(log)).toEqual(["go on"]);
});

test("a context read before an undo does not bring the message back", async () => {
  const log = host().start();
  const before = context(user("m1", "goal", 10), user("m2", APPROVAL, 20));
  await log.sync(info(), before);
  log.observe(undone("m2", 30));
  await log.sync(info(), before);
  expect(await texts(log)).toEqual(["goal"]);
});

test("an undo in the same millisecond as a withdrawal leaves no approval behind", async () => {
  const log = host().start();
  sent(log, "m1", APPROVAL, 10);
  await log.sync(info(), context(approval));
  sent(log, "m2", WITHDRAWAL, 30);
  sent(log, "m3", "typo", 30);
  log.observe(undone("m3", 40));
  sent(log, "m4", "go on", 42);
  expect(await texts(log)).toEqual(["go on"]);
  compacted(log, 50, 51);
  await log.sync(info(), context(compactedAt(50), assistant(60)));
  expect(await texts(log)).toEqual(["go on"]);
});

for (const [name, sentAt, expected] of [
  ["keeps what was sent after it", 42, [APPROVAL, WITHDRAWAL]],
  ["clears the session when a message is as old as the undo", 40, []],
] as const) {
  test(`an undo processed late ${name}`, async () => {
    const log = host().start();
    sent(log, "m1", APPROVAL, 10);
    sent(log, "m2", "typo", 20);
    await log.sync(info(), context(approval, user("m3", WITHDRAWAL, sentAt)));
    log.observe(undone("m2", 40));
    expect(await texts(log)).toEqual([...expected]);
  });
}

test("an undo to a message whose delivery was missed clears the session", async () => {
  const { start } = host();
  const first = start();
  await earlier(first, "m1", APPROVAL, 5);
  first.observe(enqueued("m2", "typo", 10));
  await earlier(first, "m3", WITHDRAWAL, 20);
  const log = start();
  log.observe(undone("m2", 40));
  expect(await texts(log)).toEqual([]);
});

test("an undo removes a queued message; its delivery would count as a gap", async () => {
  const log = host().start();
  await log.sync(info(), context(user("m1", "goal", 10)));
  sent(log, "m2", "typo", 20);
  log.observe(enqueued("m3", "queued", 25));
  log.observe(undone("m2", 30));
  expect(await texts(log)).toEqual(["goal"]);
  log.observe(delivered("m3", 40));
  expect(await texts(log)).toEqual([]);
});

test("an older context synced after a newer one changes nothing", async () => {
  const log = host().start();
  const older = context(approval);
  await log.sync(info(), context(approval, withdrawal));
  await log.sync(info(), older);
  expect(await texts(log)).toEqual([APPROVAL, WITHDRAWAL]);
});

test("a context read before a compaction does not bring the approval back", async () => {
  const log = host().start();
  const older = context(approval);
  sent(log, "m2", WITHDRAWAL, 20);
  compacted(log, 50, 51);
  sent(log, "m3", "go on", 60);
  await log.sync(info(), context(compactedAt(50), user("m3", "go on", 60)));
  await log.sync(info(), older);
  expect(await texts(log)).toEqual(["go on"]);
});

test("an older context as new as the newer one to the millisecond changes nothing", async () => {
  const log = host().start();
  const shared = [approval, user("m2", "typo", 30)];
  await log.sync(info(), context(...shared, user("m3", WITHDRAWAL, 30)));
  await log.sync(info(), context(...shared));
  expect(await texts(log)).toEqual([APPROVAL, "typo", WITHDRAWAL]);
});

test("after a restart, an undo nobody observed removes the newest message", async () => {
  const { start } = host();
  const first = start();
  await earlier(first, "m1", "goal", 10);
  await earlier(first, "m2", APPROVAL, 20);
  const log = start();
  await log.sync(info(), context(user("m1", "goal", 10)));
  expect(await texts(log)).toEqual(["goal"]);
});

test("a context read before one whose sync failed is not used", async () => {
  const { start, storage } = host();
  const log = start();
  const older = context(approval);
  sent(log, "m2", WITHDRAWAL, 20);
  await log.recent("s");
  storage.broken = "set";
  const newer = context(compactedAt(50), user("m3", "go on", 60));
  await expect(log.sync(info(), newer)).rejects.toThrow("storage is down");
  storage.broken = undefined;
  await log.sync(info(), older);
  expect(await texts(log)).toEqual([]);
  await log.sync(
    info(),
    context(compactedAt(50), user("m3", "go on", 60), assistant(61)),
  );
  expect(await texts(log)).toEqual(["go on"]);
});

test("a context as old as a lost message to the millisecond is not used", async () => {
  const { start, storage } = host();
  const log = start();
  const before = context(approval, user("m2", "typo", 20));
  storage.broken = "set";
  sent(log, "m3", WITHDRAWAL, 20);
  await log.recent("s");
  storage.broken = undefined;
  await log.sync(info(), before);
  expect(await texts(log)).toEqual([]);
});

test("a failed sync costs nothing once a newer context arrives", async () => {
  const { start, storage } = host();
  const log = start();
  await log.sync(info(), context(user("m1", "goal", 10)));
  compacted(log, 30, 31);
  await log.recent("s");
  const after = [compactedAt(30), user("m2", "go on", 40)];
  storage.broken = "set";
  await expect(log.sync(info(), context(...after))).rejects.toThrow();
  storage.broken = undefined;
  await log.sync(info(), context(...after));
  expect(await texts(log)).toEqual([]);
  await log.sync(info(), context(...after, assistant(50)));
  expect(await texts(log)).toEqual(["goal", "go on"]);
});

test("after a restart, an undone message as old as the compaction is removed", async () => {
  const { start } = host();
  const first = start();
  await earlier(first, "m1", "goal", 10);
  await first.sync(info(), context(user("m1", "goal", 10)));
  await earlier(first, "m2", APPROVAL, 20);
  compacted(first, 20, 21);
  await first.recent("s");
  const log = start();
  await log.sync(info(), context(compactedAt(20), assistant(30)));
  expect(await texts(log)).toEqual([]);
});

test("late events do not bring back what a newer context left behind", async () => {
  const { start, storage } = host();
  const log = start();
  await log.sync(info(), context(compactedAt(50), user("m3", "go on", 60)));
  sent(log, "m1", APPROVAL, 10);
  expect(await texts(log)).toEqual([]);
  sent(log, "m2", WITHDRAWAL, 20);
  expect(await texts(log)).toEqual([]);
  expect(storage.data.size).toBe(2);
  await log.sync(
    info(),
    context(compactedAt(50), user("m3", "go on", 60), assistant(61)),
  );
  expect(await texts(log)).toEqual(["go on"]);
});

/** m1 is synced, the clock is set back, and m2 withdraws what m1 allowed. */
async function withdrawnAfterClockChange(): Promise<UserMessageLog> {
  const log = host().start();
  const before = [user("m1", APPROVAL, 900), assistant(1000)];
  sent(log, "m1", APPROVAL, 900);
  await log.sync(info(), context(...before));
  sent(log, "m2", WITHDRAWAL, 940);
  await log.sync(
    info(),
    context(...before, user("m2", WITHDRAWAL, 940), assistant(945)),
  );
  return log;
}

test("a withdrawal sent after the clock was set back hides the approval", async () => {
  expect(await texts(await withdrawnAfterClockChange())).toEqual([]);
});

test("a compaction after the clock was set back does not cover the approval", async () => {
  const log = await withdrawnAfterClockChange();
  compacted(log, 1100, 1101);
  await log.sync(
    info(),
    context(compactedAt(1100), user("m3", "go on", 1110), assistant(1120)),
  );
  expect(await texts(log)).toEqual(["go on"]);
});

test("a clock set back before the first sync does not keep the approval alone", async () => {
  const log = host().start();
  sent(log, "m1", APPROVAL, 1000);
  sent(log, "m2", WITHDRAWAL, 940);
  expect(await texts(log)).toEqual([]);
  compacted(log, 950, 951);
  await log.sync(
    info(),
    context(compactedAt(950), user("m3", "go on", 960), assistant(965)),
  );
  expect(await texts(log)).toEqual(["go on"]);
});

test("late events for messages a context already showed cost nothing", async () => {
  const log = host().start();
  await log.sync(info(), context(approval, withdrawal, assistant(21)));
  sent(log, "m1", APPROVAL, 10);
  expect(await texts(log)).toEqual([APPROVAL, WITHDRAWAL]);
  sent(log, "m2", WITHDRAWAL, 20);
  compacted(log, 30, 31);
  await log.sync(info(), context(compactedAt(30), assistant(40)));
  expect(await texts(log)).toEqual([APPROVAL, WITHDRAWAL]);
});

test("an undo dated before its message clears the session", async () => {
  const log = host().start();
  sent(log, "m1", "goal", 900);
  sent(log, "m2", APPROVAL, 1000);
  log.observe(undone("m2", 940));
  expect(await texts(log)).toEqual([]);
});

test("a context read before an undo does not start the log", async () => {
  const { start } = host();
  await earlier(start(), "m1", "goal", 10);
  const log = start();
  log.observe(undone("m2", 30));
  await log.sync(info(), context(user("m2", APPROVAL, 20)));
  expect(await texts(log)).toEqual([]);
});

test("a context read too early hides what an earlier instance stored", async () => {
  const { start } = host();
  const first = start();
  await earlier(first, "m1", APPROVAL, 10);
  await earlier(first, "m3", "typo", 30);
  const log = start(); // m2, the withdrawal, was sent while nothing ran.
  log.observe(undone("m3", 40));
  await log.sync(info(), context(approval, withdrawal, user("m3", "typo", 30)));
  expect(await texts(log)).toEqual([]);
});

test("a compaction that starts as another ends is not covered by it", async () => {
  const log = host().start();
  await log.sync(info(), context(assistant(2)));
  compacted(log, 5, 6);
  log.observe(enqueued("m1", APPROVAL, 3));
  log.observe(delivered("m1", 6));
  log.observe(enqueued("m2", WITHDRAWAL, 6));
  await log.sync(
    info(),
    context(compactedAt(6), user("m3", "go on", 8), assistant(10)),
  );
  expect(await texts(log)).toEqual(["go on"]);
  log.observe(delivered("m2", 6));
  expect(await texts(log)).toEqual([]);
});

test("after a restart, a compaction that started as another ended is not covered", async () => {
  const { start } = host();
  const first = start();
  await first.sync(info(), context(assistant(2)));
  await earlier(first, "m1", APPROVAL, 5);
  compacted(first, 4, 6);
  await first.recent("s");
  const log = start(); // m1 was undone, and the next compaction started at 6.
  await log.sync(
    info(),
    context(compactedAt(6), user("m4", "go on", 9), assistant(10)),
  );
  expect(await texts(log)).toEqual(["go on"]);
});

test("repeated syncs after an unobserved compaction keep what came after it", async () => {
  const { start, storage } = host();
  await earlier(start(), "m0", "goal", 10);
  const log = start();
  const after = [compactedAt(50), user("m1", "go on", 60)];
  await log.sync(info(), context(...after, assistant(61)));
  sent(log, "m2", "more", 70);
  await log.sync(info(), context(...after, assistant(71)));
  await log.sync(
    info(),
    context(...after, user("m2", "more", 70), assistant(81)),
  );
  expect(await texts(log)).toEqual(["go on", "more"]);
  expect(storage.data.get("user-log/s")).toEqual({ covered: 50 });
});

test("a session without a compaction stores no compaction time", async () => {
  const { start, storage } = host();
  await start().sync(info(), context(user("m1", "goal", 10)));
  expect([...storage.data.keys()]).toEqual(["user-message/s/m1"]);
});

test("child sessions, other directories, synthetic items and compaction items are ignored", async () => {
  const { start, storage, sessions } = host();
  const child = info({ id: "child", parentID: "s" });
  sessions.set("child", child);
  const log = start();
  const inChild = { sessionID: "child", inboxID: "c1" };
  const item = { type: "user", payload: { text: "brief" } };
  log.observe(event("session.inbox.enqueued", 10, { ...inChild, item }));
  log.observe(event("session.inbox.delivered", 10, inChild));
  await log.sync(child, context(user("c1", "brief", 10)));
  log.observe({
    ...enqueued("m1", "elsewhere", 10),
    location: { directory: "/other" },
  });
  await log.sync(
    info({ location: { directory: "/other" } }),
    context(user("m1", "elsewhere", 10)),
  );
  for (const type of ["synthetic", "compaction"]) {
    const other = { type, payload: { text: "note" } };
    log.observe(
      event("session.inbox.enqueued", 11, { inboxID: type, item: other }),
    );
    log.observe(delivered(type, 11));
  }
  expect(await texts(log)).toEqual([]);
  expect(await texts(log, "child")).toEqual([]);
  expect([...storage.data.keys()]).toEqual([]);
});

test("delivered items that are not user messages do not cost the session its log", async () => {
  const log = host().start();
  await log.sync(info(), context(user("m1", "goal", 10)));
  log.observe(
    event("session.inbox.enqueued", 20, {
      inboxID: "c",
      item: { type: "compaction", payload: {} },
    }),
  );
  log.observe(delivered("c", 20));
  compacted(log, 20, 21);
  await log.sync(info(), context(compactedAt(20), user("m2", "go on", 30)));
  expect(await texts(log)).toEqual(["goal", "go on"]);
});

test("a forked session does not record inherited messages", async () => {
  const log = host().start();
  await log.sync(
    info({ fork: { sessionID: "origin" }, time: { created: 20 } }),
    context(approval, user("m2", "new here", 20)),
  );
  expect(await texts(log)).toEqual(["new here"]);
});

test("secrets are redacted before storage", async () => {
  const { start, storage } = host();
  const log = start();
  const token = `ghp_${"a1B2".repeat(9)}`;
  sent(log, "m1", `use ${token}`, 10);
  await log.sync(
    info(),
    context(user("m1", `use ${token}`, 10), user("m2", `or ${token}`, 20)),
  );
  expect(await texts(log)).toEqual([
    "use [REDACTED:github]",
    "or [REDACTED:github]",
  ]);
  expect(JSON.stringify([...storage.data])).not.toContain(token);
});

test("a long message is stored with its middle elided", async () => {
  const log = host().start();
  sent(log, "m1", `start ${"x".repeat(20_000)} end`, 10);
  const [text = ""] = await texts(log);
  expect(text.length).toBeLessThanOrEqual(16_000);
  expect(text).toStartWith("start ");
  expect(text).toEndWith(" end");
});

test("only the newest 50 messages stay", async () => {
  const { start, storage } = host();
  const log = start();
  log.observe(enqueued("pending", "later", 1));
  for (let n = 1; n <= 52; n++) sent(log, `m${n}`, `text ${n}`, n);
  const kept = await texts(log);
  expect(kept).toHaveLength(50);
  expect(kept.at(0)).toBe("text 3");
  expect(kept.at(-1)).toBe("text 52");
  expect(storage.data.has("user-message/s/pending")).toBe(true);
  const all = Array.from({ length: 60 }, (_, n) =>
    user(`c${n}`, `context ${n}`, 100 + n),
  );
  await log.sync(info(), context(...all));
  expect((await texts(log)).at(0)).toBe("context 10");
  expect(await texts(log)).toHaveLength(50);
});

test("a new instance on the same storage reads the same messages", async () => {
  const { start } = host();
  const first = start();
  sent(first, "m1", "goal", 10);
  sent(first, "m2", "go on", 20);
  const before = await first.recent("s");
  expect(before).toHaveLength(2);
  expect(await start().recent("s")).toEqual(before);
});

test("deleting the session deletes its entries", async () => {
  const { start, storage, sessions } = host();
  sessions.set("s2", info({ id: "s2" }));
  const log = start();
  const running = context(compactedAt(5), user("m1", "goal", 10));
  await log.sync(info(), running);
  await log.sync(info({ id: "s2" }), context(user("other", "kept", 10)));
  log.observe(enqueued("m2", "pending", 20));
  log.observe(withoutLocation(event("session.deleted", 30, {})));
  await log.sync(info(), running);
  expect(await texts(log)).toEqual([]);
  expect([...storage.data.keys()]).toEqual(["user-message/s2/other"]);
});

test("malformed events are ignored", async () => {
  const { start, storage } = host();
  const log = start();
  const valid = enqueued("m1", "goal", 10);
  const malformed: unknown[] = [
    undefined,
    null,
    "session.deleted",
    [],
    {},
    { type: "session.inbox.enqueued" },
    { ...valid, data: null },
    { ...valid, created: "10" },
    { ...valid, created: Number.NaN },
    { ...valid, data: { sessionID: 1, inboxID: "m1" } },
    { ...valid, data: { sessionID: "s", inboxID: "m1" } },
    { ...valid, data: { sessionID: "s", inboxID: "m1", item: {} } },
    {
      ...valid,
      data: { sessionID: "s", inboxID: "m1", item: { type: "user" } },
    },
    event("session.inbox.delivered", 10, {}),
    event("session.revert.committed", 10, { to: 4 }),
  ];
  for (const value of malformed) expect(() => log.observe(value)).not.toThrow();
  expect(await texts(log)).toEqual([]);
  expect(storage.data.size).toBe(0);
});

test("an unreadable event leaves the next compaction uncovered", async () => {
  const log = host().start();
  await log.sync(info(), context(approval));
  log.observe(event("session.inbox.delivered", 20, { inboxID: 7 }));
  compacted(log, 30, 31);
  await log.sync(info(), context(compactedAt(30), user("m3", "go on", 40)));
  expect(await texts(log)).toEqual(["go on"]);
});

const failures: [string, StorageCall | "lookup"][] = [
  ["the session lookup", "lookup"],
  ["a storage write", "set"],
  ["a storage read", "get"],
];

for (const [name, call] of failures) {
  test(`after ${name} fails, a compaction does not cover the session`, async () => {
    const { start, storage, sessions, logged } = host();
    const log = start();
    await log.sync(info(), context(approval));
    if (call === "lookup") sessions.delete("s");
    else storage.broken = call;
    sent(log, "m2", WITHDRAWAL, 20);
    sent(log, "m3", "and stay off main", 21);
    expect(await texts(log)).toEqual([]);
    expect(logged).toHaveLength(1);
    sessions.set("s", info());
    storage.broken = undefined;
    compacted(log, 30, 31);
    sent(log, "m4", "go on", 40);
    await log.sync(info(), context(compactedAt(30), user("m4", "go on", 40)));
    expect(await texts(log)).toEqual(["go on"]);
  });
}

test("the next sync repairs what a failure lost, and compactions count again", async () => {
  const { start, storage } = host();
  const log = start();
  await log.sync(info(), context(approval));
  storage.broken = "set";
  sent(log, "m2", WITHDRAWAL, 20);
  await log.recent("s");
  storage.broken = undefined;
  await log.sync(info(), context(approval, withdrawal, assistant(21)));
  compacted(log, 30, 31);
  await log.sync(info(), context(compactedAt(30), user("m3", "go on", 40)));
  expect(await texts(log)).toEqual([APPROVAL, WITHDRAWAL, "go on"]);
});

test("a context read before a failure does not make the log complete", async () => {
  const { start, storage } = host();
  const log = start();
  const before = context(approval, assistant(11));
  await log.sync(info(), before);
  storage.broken = "set";
  sent(log, "m2", WITHDRAWAL, 20);
  await log.recent("s");
  storage.broken = undefined;
  await log.sync(info(), before);
  expect(await texts(log)).toEqual([]);
  compacted(log, 30, 31);
  await log.sync(info(), context(compactedAt(30), user("m3", "go on", 40)));
  expect(await texts(log)).toEqual(["go on"]);
});

test("a failed sync rejects, shows nothing old, and later work still runs", async () => {
  const { start, storage } = host();
  await earlier(start(), "m1", APPROVAL, 10);
  const log = start();
  storage.broken = "remove";
  const after = [compactedAt(50), user("m3", "go on", 60)];
  await expect(log.sync(info(), context(...after))).rejects.toThrow(
    "storage is down",
  );
  expect(await texts(log)).toEqual([]);
  storage.broken = undefined;
  await log.sync(info(), context(...after, assistant(61)));
  expect(await texts(log)).toEqual(["go on"]);
});

test("a message sent before this instance started and delivered after it leaves a gap", async () => {
  const log = host().start();
  await log.sync(info(), context(approval));
  log.observe(delivered("m2", 20));
  compacted(log, 30, 31);
  await log.sync(info(), context(compactedAt(30), user("m3", "go on", 40)));
  expect(await texts(log)).toEqual(["go on"]);
});

test("a pending message outlives the drop and is found when it is delivered", async () => {
  const { start } = host();
  const first = start();
  sent(first, "m1", APPROVAL, 10);
  first.observe(enqueued("m2", WITHDRAWAL, 20));
  await first.recent("s");
  const log = start();
  await log.sync(info(), context(compactedAt(50), assistant(60)));
  expect(await texts(log)).toEqual([]);
  log.observe(delivered("m2", 70));
  expect(await log.recent("s")).toEqual([
    { id: "m2", text: WITHDRAWAL, time: { created: 70 } },
  ]);
});

test("a message the context showed first is not hidden by its late events", async () => {
  const log = host().start();
  await log.sync(info(), context(approval, withdrawal));
  log.observe(enqueued("m2", WITHDRAWAL, 19));
  expect(await texts(log)).toEqual([APPROVAL, WITHDRAWAL]);
  log.observe(delivered("m2", 20));
  expect(await texts(log)).toEqual([APPROVAL, WITHDRAWAL]);
});

test("a message delivered after the context was read stays", async () => {
  const { start } = host();
  const log = start();
  sent(log, "m2", WITHDRAWAL, 20);
  await log.sync(info(), context(approval));
  expect(await texts(log)).toEqual([APPROVAL, WITHDRAWAL]);
});

for (const [name, away] of [
  [
    "an event from another directory",
    event("session.compaction.ended", 20, {}, "/other"),
  ],
  ["a move", event("session.moved", 20, { location: { directory: "/other" } })],
] as const) {
  test(`after ${name}, a compaction does not cover the session until the next sync`, async () => {
    const log = host().start();
    await log.sync(info(), context(approval));
    log.observe(away);
    compacted(log, 30, 31);
    await log.sync(info(), context(compactedAt(30), user("m2", "go on", 40)));
    expect(await texts(log)).toEqual(["go on"]);
    compacted(log, 50, 51);
    await log.sync(info(), context(compactedAt(50), user("m3", "done?", 60)));
    expect(await texts(log)).toEqual(["go on", "done?"]);
  });
}

test("an event without a location is placed by its session", async () => {
  const { start, sessions, storage } = host();
  sessions.set("far", info({ id: "far", location: { directory: "/other" } }));
  sessions.set("child", info({ id: "child", parentID: "s" }));
  const log = start();
  for (const sessionID of ["s", "far", "child"]) {
    const item = { type: "user", payload: { text: `to ${sessionID}` } };
    const data = { sessionID, inboxID: `in-${sessionID}` };
    log.observe(
      withoutLocation(event("session.inbox.enqueued", 10, { ...data, item })),
    );
    log.observe(withoutLocation(event("session.inbox.delivered", 10, data)));
  }
  expect(await texts(log)).toEqual(["to s"]);
  expect([...storage.data.keys()]).toEqual(["user-message/s/in-s"]);
});

test("a compaction without a location covers only a session that is still here", async () => {
  const { start, sessions } = host();
  const log = start();
  await log.sync(info(), context(user("m1", "goal", 10)));
  log.observe(withoutLocation(started(20)));
  log.observe(withoutLocation(ended(21)));
  await log.sync(info(), context(compactedAt(20), assistant(30)));
  expect(await texts(log)).toEqual(["goal"]);
  sessions.set("s", info({ location: { directory: "/other" } }));
  log.observe(withoutLocation(started(40)));
  log.observe(withoutLocation(ended(41)));
  await log.recent("s");
  sessions.set("s", info());
  await log.sync(info(), context(compactedAt(40), assistant(50)));
  expect(await texts(log)).toEqual([]);
});
