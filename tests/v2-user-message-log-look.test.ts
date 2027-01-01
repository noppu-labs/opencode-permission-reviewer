import { expect, test } from "bun:test";
import type { SessionInfo } from "@opencode/client";
import type { ContextMessages } from "../src/adapters/opencode/v2/host-api.ts";
import {
  type LogStorage,
  UserMessageLog,
} from "../src/adapters/opencode/v2/user-message-log.ts";
import { event, info, type Json } from "./v2-user-message-log-fixture.ts";

const ROW = "user-messages/s";

function storageWith(rows: Array<[string, Json]> = []): {
  data: Map<string, Json>;
  calls: { get: number; set: number; remove: number };
  storage: LogStorage;
} {
  const data = new Map<string, Json>(rows);
  const calls = { get: 0, set: 0, remove: 0 };
  const storage: LogStorage = {
    get: async (key: string): Promise<Json | undefined> => {
      calls.get += 1;
      return data.get(key);
    },
    set: async (key: string, value: Json): Promise<void> => {
      calls.set += 1;
      data.set(key, value);
    },
    remove: async (key: string): Promise<void> => {
      calls.remove += 1;
      data.delete(key);
    },
  };
  return { data, calls, storage };
}

function makeLog(storage: LogStorage): {
  log: UserMessageLog;
  hostCalls: string[];
} {
  const hostCalls: string[] = [];
  const log = new UserMessageLog({
    storage,
    directory: "/workspace",
    session: async (): Promise<SessionInfo> => {
      hostCalls.push("session");
      return info();
    },
    context: async (): Promise<ContextMessages> => {
      hostCalls.push("context");
      return [];
    },
    log: (): void => {},
  });
  return { log, hostCalls };
}

test.each<[string, Json | undefined, boolean]>([
  ["no row", undefined, false],
  ["a damaged row", { broken: true }, false],
  ["a list with a damaged entry", [{ id: "m1" }], false],
  ["a row with only a compaction mark", [{ compaction: 10 }], false],
  [
    "a row with a logged message",
    [{ id: "m1", text: "Fix", time: { created: 1 } }],
    true,
  ],
  [
    "a row with a logged message and a mark",
    [{ id: "m1", text: "Fix", time: { created: 1 } }, { compaction: 10 }],
    true,
  ],
])("the read-only look on %s", async (_name, row, expected) => {
  const { data, calls, storage } = storageWith();
  if (row !== undefined) data.set(ROW, row);
  const { log, hostCalls } = makeLog(storage);
  expect(await log.hasLoggedMessage("s")).toBe(expected);
  expect(calls).toEqual({ get: 1, set: 0, remove: 0 });
  expect(hostCalls).toEqual([]);
});

test("the read-only look does not wait in the log queue", async () => {
  const { data, calls, storage } = storageWith([
    [ROW, [{ id: "m1", text: "Fix", time: { created: 1 } }]],
  ]);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const log = new UserMessageLog({
    storage,
    directory: "/workspace",
    session: async (): Promise<SessionInfo> => {
      await gate;
      return info();
    },
    context: async (): Promise<ContextMessages> => [],
    log: (): void => {},
  });
  log.observe(event("session.execution.started", 1, {}, "/workspace"));
  const result = await Promise.race([
    log.hasLoggedMessage("s"),
    new Promise<string>((resolve) => setTimeout(() => resolve("blocked"), 50)),
  ]);
  expect(result).toBe(true);
  expect(calls).toEqual({ get: 1, set: 0, remove: 0 });
  expect(data.get(ROW)).toEqual([
    { id: "m1", text: "Fix", time: { created: 1 } },
  ]);
  release();
});
