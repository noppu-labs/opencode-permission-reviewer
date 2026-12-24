// Every host event the log uses, with and without a location, for one folder,
// for two folders and for an instance that has just started.
import { describe, expect, test } from "bun:test";
import {
  APPROVAL,
  ELSEWHERE,
  FakeHost,
  GOAL,
  WITHDRAWAL,
} from "./v2-user-message-log-fixture.ts";

type Plugin = ReturnType<FakeHost["start"]>;

type Before = () => Promise<void>;

interface Case {
  /** What happens before the instance under test may start. */
  before?: (host: FakeHost) => Promise<void>;
  event: (host: FakeHost) => Promise<void>;
  stored: string[] | undefined;
  shown: string[];
}

const cases: Record<string, Case> = {
  "a queued message": {
    event: (host: FakeHost) => host.enqueue("m2", APPROVAL),
    stored: ["m1"],
    shown: [GOAL],
  },
  "a cancelled message": {
    before: (host: FakeHost) => host.enqueue("m2", APPROVAL),
    event: (host: FakeHost) =>
      host.publish("session.inbox.cancelled", { inboxID: "m2" }),
    stored: ["m1"],
    shown: [GOAL],
  },
  "a delivered message": {
    before: (host: FakeHost) => host.enqueue("m2", APPROVAL),
    event: (host: FakeHost) => host.deliver("m2", APPROVAL),
    stored: ["m1", "m2"],
    shown: [GOAL, APPROVAL],
  },
  "the start of a compaction": {
    event: (host: FakeHost) => host.startCompaction(),
    stored: ["m1", "|"],
    shown: [GOAL],
  },
  "a committed undo": {
    before: (host: FakeHost) => host.send("m2", APPROVAL),
    event: (host: FakeHost) => host.undo("m2"),
    stored: ["m1"],
    shown: [GOAL],
  },
  "a deleted session": {
    event: async (host: FakeHost) => {
      host.broken.add("session").add("context");
      await host.publish("session.deleted");
      host.broken.clear();
      host.rows = [];
    },
    stored: undefined,
    shown: [],
  },
  "a delivery without an ID": {
    before: async (host: FakeHost) => {
      host.instances.forEach((instance) => {
        instance.deaf = true;
      });
      await host.send("m2", APPROVAL);
      host.instances.forEach((instance) => {
        instance.missed.length = 0;
        instance.deaf = false;
      });
    },
    event: (host: FakeHost) => host.publish("session.inbox.delivered"),
    stored: ["m1", "m2"],
    shown: [GOAL, APPROVAL],
  },
};

const settings: Record<
  string,
  (host: FakeHost, before: Before) => Promise<Plugin>
> = {
  "one folder": async (host: FakeHost, before: Before) => {
    const plugin = host.start();
    await host.send("m1", GOAL);
    await before();
    return plugin;
  },
  "two folders": async (host: FakeHost, before: Before) => {
    host.start(ELSEWHERE);
    const plugin = host.start();
    await host.send("m1", GOAL);
    await before();
    return plugin;
  },
  "an instance that just started": async (host: FakeHost, before: Before) => {
    const gone = host.start();
    await host.send("m1", GOAL);
    await before();
    gone.deaf = true;
    return host.start();
  },
};

describe.each([
  ["located", true],
  ["without a location", false],
])("%s", (_name, located) => {
  describe.each(Object.entries(settings))("%s", (_setting, start) => {
    test.each(Object.entries(cases))(
      "%s",
      async (_event, { before, event, stored, shown }) => {
        const host = new FakeHost();
        host.located = located;
        const plugin = await start(host, async () => before?.(host));
        await event(host);
        expect(host.stored).toEqual(stored);
        expect(await plugin.shown()).toEqual(shown);
        expect(host.logged).toEqual([]);
      },
    );

    test("a moved session", async () => {
      const host = new FakeHost();
      host.located = located;
      const plugin = await start(host, async () => {});
      const there =
        host.instances.find(({ directory }) => directory === ELSEWHERE) ??
        host.start(ELSEWHERE);
      await host.move(ELSEWHERE);
      await host.send("m2", WITHDRAWAL);
      await host.swap();
      expect(await there.shown()).toEqual([GOAL, WITHDRAWAL]);
      expect(host.stored).toEqual(["m1", "m2", "|"]);
      expect(plugin.shown()).rejects.toThrow("Session location mismatch");
    });
  });
});

test("queued texts are freed when the session moves away and back", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  await host.enqueue("m2", APPROVAL);
  await host.move(ELSEWHERE);
  await host.move("/workspace");
  const before = host.calls.length;
  await host.deliver("m2", APPROVAL);
  expect(host.calls.slice(before)).toContain("context");
  expect(await plugin.shown()).toEqual([GOAL, APPROVAL]);
});

test("a known delivery appends without reading the context", async () => {
  const host = new FakeHost();
  host.start();
  await host.send("m1", GOAL);
  const before = host.calls.length;
  await host.send("m2", APPROVAL);
  expect(host.calls.slice(before)).toEqual(["session", "get", "set"]);
});

test.each([
  ["no data", { type: "session.inbox.delivered", created: 1 }],
  ["no session", { type: "session.compaction.started", created: 1, data: {} }],
  ["another type", { type: "session.idle", data: { sessionID: "s" } }],
  ["a string", "session.deleted"],
])("an event with %s is ignored", async (_name, value) => {
  const host = new FakeHost();
  const plugin = host.start();
  plugin.log.observe(value);
  await host.send("m1", GOAL);
  expect(host.logged).toEqual([]);
  expect(await plugin.shown()).toEqual([GOAL]);
});

test.each([
  ["session.inbox.enqueued", { inboxID: "x", item: { type: "user" } }],
  ["session.inbox.enqueued", { inboxID: "x" }],
  ["session.inbox.cancelled", {}],
  ["session.revert.committed", {}],
])("%s with data that cannot be used reads the context", async (type, data) => {
  const host = new FakeHost();
  host.start();
  await host.send("m1", GOAL);
  host.rows.pop();
  await host.publish(type, data);
  expect(host.stored).toEqual([]);
});

test("a start without a time reads the context", async () => {
  const host = new FakeHost();
  host.start();
  await host.send("m1", GOAL);
  host.rows.pop();
  await host.publish("session.compaction.started", {}, "soon");
  expect(host.stored).toEqual([]);
});
