// Every host event the log uses, with and without a location, for one folder,
// for two folders and for an instance that has just started.
import { describe, expect, test } from "bun:test";
import { defined } from "./helpers.ts";
import {
  APPROVAL,
  ELSEWHERE,
  event,
  FakeHost,
  GOAL,
  info,
  settled,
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
  "a delivery that is not the user's": {
    event: (host: FakeHost) => host.sendSynthetic("n1"),
    stored: ["m1"],
    shown: [GOAL],
  },
  "a started execution": {
    event: (host: FakeHost) => host.publish("session.execution.started"),
    stored: ["m1"],
    shown: [GOAL],
  },
  "another event of the session": {
    event: (host: FakeHost) => host.publish("session.step.started"),
    stored: ["m1"],
    shown: [GOAL],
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

    // OpenCode swaps in no summary while a compaction runs, and none in a deleted session.
    test.each(
      Object.entries(cases).filter(
        ([name]) =>
          name !== "the start of a compaction" && name !== "a deleted session",
      ),
    )("%s, then a summary that was ready", async (_event, scene) => {
      const host = new FakeHost();
      host.located = located;
      const plugin = await start(host, async () => scene.before?.(host));
      await scene.event(host);
      await host.swap();
      expect(await plugin.shown()).toEqual(scene.shown);
    });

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
      await expect(plugin.shown()).rejects.toThrow("Session location mismatch");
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

test("the text of a delivered message is gone for a second delivery", async () => {
  const host = new FakeHost();
  host.start();
  await host.send("m1", GOAL);
  const before = host.calls.length;
  await host.publish("session.inbox.delivered", { inboxID: "m1" });
  expect(host.calls.slice(before)).toContain("context");
});

test.each([
  ["no data", { type: "session.inbox.delivered", created: 1 }],
  ["no session", { type: "session.compaction.started", created: 1, data: {} }],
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

describe("the first read of a session", () => {
  function restart(host: FakeHost): Plugin {
    for (const instance of host.instances) instance.deaf = true;
    host.calls.length = 0;
    return host.start();
  }

  async function withGoal(): Promise<FakeHost> {
    const host = new FakeHost();
    host.start();
    await host.send("m1", WITHDRAWAL);
    await host.send("m2", GOAL);
    return host;
  }

  const wakes: Record<string, (host: FakeHost) => Promise<void>> = {
    "a synthetic message": (host: FakeHost) => host.sendSynthetic("n1"),
    "a started execution": (host: FakeHost) =>
      host.publish("session.execution.started"),
    "text of a running turn": (host: FakeHost) =>
      host.publish("session.text.delta", { text: "a" }),
    "a step of a running turn": (host: FakeHost) =>
      host.publish("session.step.ended"),
    "a permission request": (host: FakeHost) =>
      host.publish("permission.asked"),
  };

  test.each(Object.entries(wakes))(
    "%s after a restart keeps the earlier messages through a summary that was ready",
    async (_event, wake) => {
      const host = await withGoal();
      const plugin = restart(host);
      await wake(host);
      await host.swap();
      await host.send("m3", "go on");
      expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL, "go on"]);
    },
  );

  test("happens once for many events", async () => {
    const host = await withGoal();
    const plugin = restart(host);
    const delta = event("session.text.delta", 1, { text: "a" });
    for (let i = 0; i < 200; i++) plugin.log.observe(delta);
    await settled();
    expect(host.calls).toEqual(["session", "context", "get"]);
    for (let i = 0; i < 200; i++) plugin.log.observe(delta);
    await host.publish("session.execution.started");
    await host.sendSynthetic("n1");
    expect(host.calls).toHaveLength(3);
  });

  test("asks once for a session the log does not keep, and never for its context", async () => {
    const host = new FakeHost();
    host.located = false;
    host.session = info({ parentID: "p" });
    host.start();
    for (let i = 0; i < 200; i++)
      await host.publish("session.text.delta", { text: "a" });
    await host.publish("session.execution.started");
    await host.sendSynthetic("n1");
    await host.publish("session.inbox.cancelled", { inboxID: "n2" });
    expect(host.calls).toEqual(["session"]);
  });

  test("ignores events located in another folder", async () => {
    const host = new FakeHost();
    host.session = info({ location: { directory: ELSEWHERE } });
    host.start();
    await host.publish("session.text.delta", { text: "a" });
    await host.publish("session.execution.started");
    expect(host.calls).toEqual([]);
  });

  test("a plain event located in another folder changes nothing", async () => {
    const host = await withGoal();
    const plugin = defined(host.instances[0], "the first instance");
    const calls = host.calls.length;
    plugin.log.observe(event("session.text.delta", 1, {}, ELSEWHERE));
    await settled();
    await host.enqueue("m3", APPROVAL);
    expect(host.calls).toHaveLength(calls);
    await host.deliver("m3", APPROVAL);
    // An append, which needs the row this instance remembers.
    expect(host.calls.slice(calls)).toEqual(["session", "get", "set"]);
  });

  test("is not repeated by plain events after a failure, but by the next one that counts", async () => {
    const host = await withGoal();
    const plugin = restart(host);
    host.broken.add("get");
    for (let i = 0; i < 20; i++)
      await host.publish("session.text.delta", { text: "a" });
    expect(host.calls).toEqual(["session", "context", "get"]);
    await host.publish("session.execution.started");
    expect(host.calls).toHaveLength(6);
    host.broken.clear();
    await host.publish("session.text.delta", { text: "a" });
    expect(host.calls).toHaveLength(6);
    await host.sendSynthetic("n1");
    expect(host.calls).toHaveLength(9);
    await host.swap();
    expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL]);
  });

  test("is repeated for events that came while the failing one ran", async () => {
    const host = await withGoal();
    const plugin = restart(host);
    const release = host.hold("get");
    host.broken.add("get");
    await host.sendSynthetic("n1");
    await host.publish("session.execution.started");
    // The first read, held at the storage; all but its own event wait.
    expect(host.calls).toEqual(["session", "context", "get"]);
    release();
    await Promise.resolve();
    host.broken.clear();
    await settled();
    await host.publish("session.step.started");
    await host.swap();
    expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL]);
  });

  test("is repeated once when several events wait for it", async () => {
    const host = await withGoal();
    restart(host);
    const release = host.hold("context");
    host.broken.add("context");
    await host.sendSynthetic("n1");
    await host.sendSynthetic("n2");
    await host.publish("session.execution.started");
    await host.publish("session.text.delta", { text: "a" });
    const calls = host.calls.length;
    release();
    await Promise.resolve();
    host.broken.clear();
    await settled();
    expect(host.calls.slice(calls)).toEqual(["session", "context", "get"]);
  });

  test("is repeated once for a session the log does not keep", async () => {
    const host = new FakeHost();
    host.located = false;
    host.session = info({ parentID: "p" });
    host.start();
    const release = host.hold("session");
    host.broken.add("session");
    await host.sendSynthetic("n1");
    await host.sendSynthetic("n2");
    await host.publish("session.execution.started");
    release();
    await Promise.resolve();
    host.broken.clear();
    await settled();
    expect(host.calls).toEqual(["session", "session"]);
  });

  test("happens again after a move that was heard before the read failed", async () => {
    const host = await withGoal();
    const plugin = restart(host);
    const release = host.hold("get");
    host.broken.add("get");
    await host.publish("session.step.started");
    await host.publish("session.execution.started");
    await host.move(ELSEWHERE);
    await host.move("/workspace");
    release();
    await Promise.resolve();
    host.broken.clear();
    await settled();
    await host.sendSynthetic("n1");
    await host.publish("session.execution.started");
    await host.swap();
    expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL]);
  });

  test("happens at an event after a review that could not read", async () => {
    const host = await withGoal();
    const plugin = restart(host);
    host.broken.add("get");
    await plugin.shown();
    host.broken.clear();
    await host.publish("session.step.started");
    await host.swap();
    expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL]);
  });

  test("is repeated after a later read or append failed", async () => {
    const host = await withGoal();
    const plugin = restart(host);
    await host.publish("session.step.started");
    host.broken.add("get");
    await plugin.shown();
    host.broken.clear();
    await host.publish("session.execution.started");
    await host.swap();
    expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL]);
    host.broken.add("set");
    await host.send("m3", APPROVAL);
    host.broken.clear();
    await host.publish("session.execution.started");
    await host.swap();
    expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL, APPROVAL]);
  });

  test("is not repeated for a deleted session by events from before", async () => {
    const host = await withGoal();
    restart(host);
    const release = host.hold("context");
    await host.sendSynthetic("n1");
    host.broken.add("session").add("context");
    await host.publish("session.deleted");
    const calls = host.calls.length;
    release();
    await settled();
    expect(host.calls.slice(calls)).toEqual(["remove"]);
  });

  test("is left out when a review has read the row", async () => {
    const host = await withGoal();
    const plugin = restart(host);
    await plugin.shown();
    const calls = host.calls.length;
    await host.publish("session.step.started");
    await host.sendSynthetic("n1");
    expect(host.calls).toHaveLength(calls);
  });

  test("keeps the text of a message queued by the same event", async () => {
    const host = await withGoal();
    const plugin = restart(host);
    await host.enqueue("m3", APPROVAL);
    expect(host.calls).toEqual(["session", "context", "get"]);
    await host.deliver("m3", APPROVAL);
    expect(host.calls.slice(3)).toEqual(["session", "get", "set"]);
    await host.swap();
    expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL, APPROVAL]);
  });

  test("happens again when a session comes back", async () => {
    const host = await withGoal();
    const plugin = defined(host.instances[0], "the first instance");
    await host.publish("session.step.started");
    await host.move(ELSEWHERE);
    await host.publish("session.step.started");
    await host.move("/workspace");
    await host.publish("session.step.started");
    await host.swap();
    expect(await plugin.shown()).toEqual([WITHDRAWAL, GOAL]);
  });

  test.each<[string, string, Record<string, unknown>]>([
    ["an execution", "session.execution.started", {}],
    [
      "a queued message",
      "session.inbox.enqueued",
      {
        inboxID: "m2",
        item: { type: "user", payload: { text: APPROVAL } },
      },
    ],
    ["a delivery", "session.inbox.delivered", { inboxID: "m2" }],
    ["a compaction start", "session.compaction.started", { reason: "auto" }],
    ["a committed undo", "session.revert.committed", { to: "m1" }],
    ["another event", "form.cancelled", {}],
  ])(
    "is not tried for %s that follows a deletion",
    async (_name, type, data) => {
      const host = await withGoal();
      restart(host);
      host.broken.add("session");
      await host.publish("session.deleted");
      await host.publish(type, data);
      expect(host.calls).toEqual(["remove"]);
      expect(host.logged).toEqual([]);
    },
  );

  test("a move after a deletion leaves the session deleted", async () => {
    const host = await withGoal();
    restart(host);
    host.broken.add("session");
    await host.publish("session.deleted");
    await host.move(ELSEWHERE);
    await host.move("/workspace");
    await host.publish("session.execution.started");
    expect(host.calls).toEqual(["remove"]);
    expect(host.logged).toEqual([]);
  });

  test("a second deletion removes the row again", async () => {
    const host = await withGoal();
    restart(host);
    await host.publish("session.deleted");
    host.row = [{ id: "m1", text: WITHDRAWAL, time: { created: 1 } }];
    await host.publish("session.deleted");
    expect(host.data.size).toBe(0);
  });
});

test("a deletion that only the plugin of another folder hears removes the row", async () => {
  const host = new FakeHost();
  const plugin = host.start();
  await host.send("m1", GOAL);
  host.start(ELSEWHERE);
  plugin.deaf = true;
  await host.publish("session.deleted");
  expect(host.data.size).toBe(0);
});
