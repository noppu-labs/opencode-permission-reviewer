import { expect, test } from "bun:test";
import type { SessionMessageUser } from "@opencode/client";
import {
  APPROVAL,
  assistant,
  compactedAt,
  FakeHost,
  GOAL,
  info,
  settled,
  user,
  WITHDRAWAL,
} from "./v2-user-message-log-fixture.ts";

test("a review sees the user's messages from before a compaction", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.compact();
  await host.send("m2", "go on");
  await host.compact();
  expect(await plugin.shown()).toEqual([GOAL, "go on"]);
});

test("a review keeps requests before a compaction and repeated notices after it", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", "Fix the parser");
  await host.send("m2", "Run the tests");
  await host.send("m3", "Stop before pushing");
  await host.compact();
  for (let i = 1; i <= 10; i++) await host.send(`n${i}`, "Automatic notice");
  expect(await plugin.shown(8)).toEqual([
    "Fix the parser",
    "Run the tests",
    "Stop before pushing",
    "Automatic notice",
  ]);
});

test("a background summary that ends as it starts keeps the earlier messages", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.swap();
  await host.send("m2", "go on");
  expect(await plugin.shown()).toEqual([GOAL, "go on"]);
});

test("the start of a failed compaction does not bring back what was undone after it", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.startCompaction();
  await host.endCompaction("failed");
  await host.send("m2", APPROVAL);
  expect(await plugin.shown()).toEqual([GOAL, APPROVAL]);
  await host.undo("m2");
  await host.swap();
  expect(await plugin.shown()).toEqual([GOAL]);
});

test("a compaction nobody marked hides everything before it", async () => {
  const host = new FakeHost();
  host.rows = [user("m1", APPROVAL, 1), user("m2", WITHDRAWAL, 2)];
  const plugin = host.start();
  expect(await plugin.shown()).toEqual([APPROVAL, WITHDRAWAL]);
  host.rows.push(compactedAt(3), user("m3", "go on", 4));
  expect(await plugin.shown()).toEqual(["go on"]);
  expect(host.stored).toEqual(["|", "m3"]);
});

test("undoing past a compaction brings back what the context then holds", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.compact();
  await host.send("m2", APPROVAL);
  await host.compact();
  await host.send("m3", "go on");
  await host.undo("m2");
  expect(await plugin.shown()).toEqual([GOAL]);
  await host.swap();
  expect(await plugin.shown()).toEqual([GOAL]);
});

test("the newest 50 messages are kept", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  for (let i = 1; i <= 60; i++) {
    host.now += 1;
    host.rows.push(user(`m${i}`, `message ${i}`, host.now));
  }
  await plugin.shown();
  await host.swap();
  const shown = await plugin.shown();
  expect(shown).toHaveLength(50);
  expect(shown[0]).toBe("message 11");
  expect(shown.at(-1)).toBe("message 60");
});

test("the newest 50 messages are kept when a review reads them first", async () => {
  const host = new FakeHost();
  for (let i = 1; i <= 60; i++)
    host.rows.push(user(`m${i}`, `message ${i}`, i));
  const plugin = host.start();
  await plugin.shown();
  expect(host.stored).toHaveLength(50);
  expect(host.stored?.[0]).toBe("m11");
});

test("the 51st message pushes the oldest out of the stored list", async () => {
  const host = new FakeHost();
  host.start();
  for (let i = 1; i <= 50; i++) await host.send(`m${i}`, `message ${i}`);
  expect(host.stored?.[0]).toBe("m1");
  await host.send("m51", "message 51");
  expect(host.stored).toHaveLength(50);
  expect(host.stored?.[0]).toBe("m2");
});

test("compactions do not push messages out", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", WITHDRAWAL);
  await host.send("m2", GOAL);
  for (let i = 0; i < 100; i++) await host.swap();
  expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL]);
  expect(host.stored).toHaveLength(52);
});

test("with a compaction after each message, the oldest goes with the 51st", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", WITHDRAWAL);
  await host.swap();
  for (let i = 2; i <= 50; i++) {
    await host.send(`m${i}`, `message ${i}`);
    await host.swap();
  }
  expect((await plugin.shown())[0]).toBe(WITHDRAWAL);
  await host.send("m51", "message 51");
  await host.swap();
  const shown = await plugin.shown();
  expect(shown).toHaveLength(50);
  expect(shown[0]).toBe("message 2");
});

test("an undo back over several compactions of a long session finds the older mark", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", WITHDRAWAL);
  for (let i = 0; i < 60; i++) await host.swap();
  await host.send("m2", GOAL);
  await host.swap();
  await host.send("m3", APPROVAL);
  for (let i = 0; i < 10; i++) await host.swap();
  await host.undo("m3");
  expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL]);
  await host.undo("m2");
  expect(await plugin.shown()).toEqual([WITHDRAWAL]);
});

test("an undo back to a compaction whose mark is gone shows nothing from before it", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", APPROVAL);
  await host.send("m2", WITHDRAWAL);
  await host.swap();
  await host.send("m3", GOAL);
  for (let i = 0; i < 60; i++) await host.swap();
  await host.undo("m3");
  expect(await plugin.shown()).toEqual([]);
});

test("stored text is redacted and cut to 16,000 characters", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", "Use password=hunter2hunter2 to log in");
  await host.send("m2", "x".repeat(20_000));
  const [first, second] = (host.entries ?? []).map((entry) =>
    "text" in entry ? entry.text : "",
  );
  expect(first).not.toContain("hunter2");
  expect(second?.length).toBeLessThan(16_000);
  await host.compact();
  expect(JSON.stringify(await plugin.shown())).not.toContain("hunter2");
});

test.each<[string, SessionMessageUser["metadata"]]>([
  ["another session", { sessionOrigin: { sessionID: "ses_other" } }],
  ["a schedule", { schedule: { id: "sch_1" } }],
  ["an automation", { automation: { id: "aut_1", name: "nightly" } }],
  ["a wrongly typed mark", { sessionOrigin: 7 }],
])("only messages the user sent are kept: %s", async (_name, metadata) => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.send("m2", APPROVAL, metadata);
  expect(host.stored).toEqual(["m1"]);
  expect(await plugin.shown()).toEqual([GOAL]);
  expect(host.stored).toEqual(["m1"]);
  await host.compact();
  expect(await plugin.shown()).toEqual([GOAL]);
});

test("old-host messages without metadata are kept", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  expect(await plugin.shown()).toEqual([GOAL]);
});

test("only messages the user sent are kept when a review reads the context first", async () => {
  const host = new FakeHost();
  host.rows = [
    user("m1", GOAL, 1),
    user("m2", APPROVAL, 2, { schedule: { id: "sch_1" } }),
    user("m3", APPROVAL, 3, { automation: { id: "aut_1" } }),
  ];
  const plugin = host.start();
  await plugin.shown();
  expect(host.stored).toEqual(["m1"]);
  await host.compact();
  expect(host.stored).toEqual(["m1", "|"]);
  expect(await plugin.shown()).toEqual([GOAL]);
});

test("a staged undo hides the message and what follows until it is cleared", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.send("m2", APPROVAL);
  await host.compact();
  await host.send("m3", "go on");
  await host.stageUndo("m3");
  expect(await plugin.shown()).toEqual([GOAL, APPROVAL]);
  await host.stageUndo("m2");
  expect(await plugin.shown()).toEqual([GOAL]);
  await host.clearUndo();
  expect(await plugin.shown()).toEqual([GOAL, APPROVAL, "go on"]);
  await host.stageUndo("reply_1");
  expect(await plugin.shown()).toEqual([]);
});

test("an approval undone where the plugin does not listen is not shown", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.send("m2", APPROVAL);
  expect(await plugin.shown()).toEqual([GOAL, APPROVAL]);
  host.rows = [user("m1", GOAL, 11), user("m3", "go on", 60)];
  expect(await plugin.shown()).toEqual([GOAL, "go on"]);
});

test("a review between an undo and its event does not show the undone message", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.send("m2", APPROVAL);
  await plugin.shown();
  plugin.deaf = true;
  await host.undo("m2");
  await host.send("m3", "go on");
  expect(await plugin.shown()).toEqual([GOAL, "go on"]);
  await plugin.catchUp();
  expect(await plugin.shown()).toEqual([GOAL, "go on"]);
});

test("a long message that was not compacted is shown whole", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  const text = `${APPROVAL} ${"a ".repeat(6_000)}NEVER PUSH TO MAIN ${"b ".repeat(6_000)}`;
  await host.send("m1", text);
  expect(await plugin.shown()).toEqual([text]);
});

test("/compact as the first action after a start keeps the earlier messages", async () => {
  const host = new FakeHost();
  const before = host.start();
  await host.send("m1", GOAL);
  await host.send("m2", WITHDRAWAL);
  await before.shown();
  before.deaf = true;
  host.now += 10;
  await host.publish("session.inbox.enqueued", {
    inboxID: "c1",
    item: { type: "compaction", payload: {} },
  });
  const plugin = host.start();
  // One transaction delivers the item and starts the compaction.
  host.rows.push(compactedAt(host.now, "running"));
  await host.publish("session.inbox.delivered", { inboxID: "c1" });
  await host.publish("session.compaction.started", {
    inputID: "c1",
    reason: "manual",
  });
  await host.endCompaction();
  await host.send("m3", "go on");
  expect(await plugin.shown()).toEqual([GOAL, WITHDRAWAL, "go on"]);
});

test("an undo heard by the plugins of two folders keeps the earlier messages", async () => {
  const host = new FakeHost();
  host.located = false;
  const plugin = host.start();
  const other = host.start("/elsewhere");
  await host.send("m1", WITHDRAWAL);
  await host.send("m2", GOAL);
  await host.compact();
  await host.send("m3", "typo");
  other.deaf = true;
  await host.undo("m3");
  await other.catchUp();
  await host.send("m4", "go on");
  await other.catchUp();
  expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL, "go on"]);
});

test("messages a fork inherited are not stored", async () => {
  const host = new FakeHost();
  host.session = info({
    fork: { sessionID: "p", boundary: { type: "through", messageID: "x" } },
    time: { created: 5, updated: 5 },
  });
  host.rows = [user("m1", APPROVAL, 1), assistant(2)];
  host.now = 10;
  const plugin = host.start();
  await host.send("m2", GOAL);
  expect(await plugin.shown()).toEqual([GOAL]);
  expect(host.stored).toEqual(["m2"]);
});

test("a clock set back keeps the order of the host", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  host.now = 1_000;
  await host.send("m1", APPROVAL);
  await plugin.shown();
  host.now = 100;
  await host.send("m2", WITHDRAWAL);
  await host.compact();
  expect(await plugin.shown()).toEqual([APPROVAL, WITHDRAWAL]);
});

test("a read writes only what changed", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  expect(await plugin.shown()).toEqual([]);
  expect(host.writes).toEqual([]);
  await host.send("m1", GOAL);
  await plugin.shown();
  await plugin.shown();
  expect(host.writes).toHaveLength(1);
});

test("a queued message is stored only once it is delivered", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.enqueue("m2", APPROVAL);
  await host.enqueue("m3", WITHDRAWAL);
  await plugin.shown();
  expect(host.stored).toEqual(["m1"]);
  await host.publish("session.inbox.cancelled", { inboxID: "m2" });
  await host.deliver("m3", WITHDRAWAL);
  expect(host.stored).toEqual(["m1", "m3"]);
});

test("a cancelled message leaves no text behind for a later delivery", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.enqueue("m2", APPROVAL);
  await host.publish("session.inbox.cancelled", { inboxID: "m2" });
  await host.deliver("m2", WITHDRAWAL);
  await host.swap();
  expect(await plugin.shown()).toEqual([GOAL, WITHDRAWAL]);
});

test("an undo staged while a review waits for the log counts", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.enqueue("m2", APPROVAL);
  const release = host.hold("set");
  await host.deliver("m2", APPROVAL);
  const shown = plugin.shown();
  await settled();
  await host.stageUndo("m2");
  release();
  expect(await shown).toEqual([GOAL]);
});

test("observing never waits for the log", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await plugin.shown();
  await host.enqueue("m2", APPROVAL);
  const release = host.hold("set");
  await host.deliver("m2", APPROVAL);
  expect(host.stored).toEqual(["m1"]);
  release();
  await settled();
  expect(host.stored).toEqual(["m1", "m2"]);
});

test("events heard after a newer context do not bring back what was undone", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await plugin.shown();
  plugin.deaf = true;
  await host.send("m1", GOAL);
  await host.swap();
  await host.send("m2", "typo");
  await host.swap();
  await host.send("m3", APPROVAL);
  expect(await plugin.shown()).toEqual([APPROVAL]);
  await host.undo("m2");
  // Up to the start of the first compaction.
  await plugin.catchUp(3);
  expect(await plugin.shown()).toEqual([]);
});
