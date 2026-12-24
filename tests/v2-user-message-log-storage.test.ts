import { describe, expect, test } from "bun:test";
import {
  APPROVAL,
  ELSEWHERE,
  FakeHost,
  GOAL,
  info,
  type Json,
  settled,
  WITHDRAWAL,
} from "./v2-user-message-log-fixture.ts";

const FAILED = {
  message: "Could not record a user message",
  details: "RangeError",
};

test("a refused write on an append is reported once and repaired by the next read", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", APPROVAL);
  await plugin.shown();
  host.broken.add("set");
  await host.send("m2", WITHDRAWAL);
  await host.send("m3", GOAL);
  expect(host.stored).toEqual(["m1"]);
  expect(host.logged).toEqual([FAILED]);
  host.broken.clear();
  expect(await plugin.shown()).toEqual([APPROVAL, WITHDRAWAL, GOAL]);
  expect(host.stored).toEqual(["m1", "m2", "m3"]);
});

test("a refused write on a read falls back to the context and is repaired by the next read", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", APPROVAL);
  plugin.deaf = true;
  await host.send("m2", WITHDRAWAL);
  host.broken.add("set");
  expect(await plugin.shown()).toEqual([APPROVAL, WITHDRAWAL]);
  expect(await plugin.shown()).toEqual([APPROVAL, WITHDRAWAL]);
  expect(host.logged).toEqual([
    {
      message:
        "Could not use the user message log; the review used the session context",
      details: "RangeError",
    },
  ]);
  expect(host.stored).toEqual(["m1"]);
  host.broken.clear();
  expect(await plugin.shown()).toEqual([APPROVAL, WITHDRAWAL]);
  expect(host.stored).toEqual(["m1", "m2"]);
});

test("a message lost to a refused write takes the earlier ones with it", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", APPROVAL);
  host.broken.add("set");
  await host.send("m2", WITHDRAWAL);
  host.broken.clear();
  await host.swap();
  await host.send("m3", "go on");
  expect(await plugin.shown()).toEqual(["go on"]);
});

test("a mark outlives a failed read after it", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  host.broken.add("context");
  await host.compact();
  host.broken.clear();
  expect(host.stored).toEqual(["m1", "|"]);
  expect(await plugin.shown()).toEqual([GOAL]);
});

describe("the stored row", () => {
  const malformed = "A stored list of user messages was malformed";
  const missing = "A stored list of user messages went missing";

  test.each<[string, Json]>([
    ["not a list", { id: "m1" }],
    ["a message without a time", [{ id: "m1", text: GOAL }]],
    ["a mark that is no number", [{ compaction: "10" }]],
    [
      "a mark with the ID of a message",
      [
        { id: "m1", text: APPROVAL, time: { created: 1 } },
        { compaction: 1, id: "m2" },
      ],
    ],
    [
      "a message with a type",
      [
        { id: "m1", text: APPROVAL, time: { created: 1 } },
        { id: "m2", text: WITHDRAWAL, time: { created: 2 }, type: "x" },
      ],
    ],
    [
      "a mark with the time of a message",
      [
        { id: "m1", text: APPROVAL, time: { created: 1 } },
        { compaction: 1, time: { created: 2 } },
      ],
    ],
    ["null", null],
  ])("%s counts as empty and is reported once", async (_name, row) => {
    const host = new FakeHost();
    host.row = row;
    await host.send("m1", GOAL);
    await host.compact();
    await host.send("m2", "go on");
    const plugin = host.start();
    expect(await plugin.shown()).toEqual(["go on"]);
    expect(host.stored).toEqual(["|", "m2"]);
    host.row = row;
    expect(await plugin.shown()).toEqual(["go on"]);
    expect(host.logged).toEqual([{ message: malformed, details: undefined }]);
  });

  test("that vanished is reported once", async () => {
    const host = new FakeHost();
    const plugin = host.start();
    await host.send("m1", GOAL);
    await host.compact();
    host.data.clear();
    expect(await plugin.shown()).toEqual([]);
    host.data.clear();
    expect(await plugin.shown()).toEqual([]);
    expect(host.logged).toEqual([{ message: missing, details: undefined }]);
  });

  test("that does not exist yet is not reported", async () => {
    const host = new FakeHost();
    const plugin = host.start();
    await plugin.shown();
    await host.send("m1", GOAL);
    await plugin.shown();
    expect(host.logged).toEqual([]);
  });
});

describe("two instances of one folder", () => {
  test("that take turns keep one list", async () => {
    const host = new FakeHost();
    const first = host.start();
    const second = host.start();
    await host.send("m1", APPROVAL);
    second.deaf = true;
    await host.send("m2", WITHDRAWAL);
    second.deaf = false;
    first.deaf = true;
    await host.send("m3", GOAL);
    first.deaf = false;
    await second.catchUp();
    await first.catchUp();
    expect(host.stored).toEqual(["m1", "m2", "m3"]);
    await host.swap();
    expect(await first.shown()).toEqual([APPROVAL, WITHDRAWAL, GOAL]);
    expect(await second.shown()).toEqual([APPROVAL, WITHDRAWAL, GOAL]);
  });

  test("do not lose a withdrawal to a late write", async () => {
    const host = new FakeHost();
    const slow = host.start();
    const quick = host.start();
    await slow.shown();
    await quick.shown();
    quick.deaf = true;
    await host.enqueue("m1", APPROVAL);
    const release = host.hold("set");
    await host.deliver("m1", APPROVAL);
    slow.deaf = true;
    await host.send("m2", WITHDRAWAL);
    await quick.catchUp();
    expect(host.stored).toEqual(["m1", "m2"]);
    release();
    await settled();
    expect(host.stored).toEqual(["m1"]);
    quick.deaf = false;
    await host.swap();
    await host.send("m3", "go on");
    expect(await quick.shown()).toEqual(["go on"]);
  });

  test("do not bring back an undone message that one hears late", async () => {
    const host = new FakeHost();
    const quick = host.start();
    const late = host.start();
    await host.send("m1", GOAL);
    late.deaf = true;
    await host.send("m2", APPROVAL);
    await host.undo("m2");
    await late.catchUp(2);
    expect(host.stored).toEqual(["m1", "m2"]);
    await host.swap();
    expect(await quick.shown()).toEqual([]);
  });
});

describe("a session the log does not keep", () => {
  const sessions = [
    ["a child session", info({ parentID: "p" })],
    ["a session elsewhere", info({ location: { directory: ELSEWHERE } })],
    [
      "a maintenance session",
      info({ metadata: { homeMemoryMaintenance: true } }),
    ],
  ] as const;

  test.each(sessions)("%s is never written", async (_name, session) => {
    const host = new FakeHost();
    host.session = session;
    host.start();
    host.located = false;
    await host.send("m1", GOAL);
    await host.startCompaction();
    await host.endCompaction();
    await host.undo("m1");
    await host.publish("session.inbox.delivered", {});
    host.located = true;
    await host.send("m2", GOAL);
    await host.compact();
    await host.undo("m2");
    expect(host.writes).toEqual([]);
    expect(host.calls).not.toContain("context");
  });

  test("a session that has left is not written by events from before", async () => {
    const host = new FakeHost();
    host.located = false;
    const plugin = host.start();
    await host.send("m1", GOAL);
    plugin.deaf = true;
    await host.send("m2", APPROVAL);
    await host.swap();
    await host.move(ELSEWHERE);
    await plugin.catchUp();
    expect(host.stored).toEqual(["m1"]);
  });

  test("shows a maintenance session's context as it is", async () => {
    const host = new FakeHost();
    host.session = sessions[2][1];
    const plugin = host.start();
    await host.send("m1", GOAL);
    expect(await plugin.shown()).toEqual([GOAL]);
    await host.compact();
    expect(await plugin.shown()).toEqual([]);
    expect(host.logged).toEqual([]);
  });
});
