import { expect, test } from "bun:test";
import {
  approval,
  assistant,
  compacted,
  compactedAt,
  context,
  delivered,
  ended,
  failed,
  host,
  info,
  sent,
  started,
  texts,
  user,
} from "./v2-user-message-log-fixture.ts";

test("a compaction that starts and ends at once keeps what came before it", async () => {
  const { start, storage } = host();
  const first = start();
  await first.sync(info(), context(user("m1", "goal", 10)));
  sent(first, "m2", "limit", 20);
  compacted(first, 30, 30);
  await first.sync(info(), context(compactedAt(30), assistant(40)));
  await first.sync(info(), context(compactedAt(30), assistant(50)));
  expect(await texts(first)).toEqual(["goal", "limit"]);
  expect(storage.data.get("user-log/s")).toEqual({ covered: 30 });
  const log = start();
  await log.sync(info(), context(compactedAt(30), assistant(60)));
  expect(await texts(log)).toEqual(["goal", "limit"]);
});

test("a first sync during a compaction is early enough to cover it", async () => {
  const log = host().start();
  sent(log, "m1", "goal", 10);
  log.observe(started(20));
  await log.sync(
    info(),
    context(user("m1", "goal", 10), compactedAt(20, "running")),
  );
  log.observe(ended(30));
  await log.sync(info(), context(compactedAt(20), assistant(40)));
  expect(await texts(log)).toEqual(["goal"]);
});

for (const [name, before] of [
  ["whose start was not observed", []],
  ["after one that failed", [started(20), failed(21)]],
  ["whose start came before a loss", [started(30), delivered("m9", 31)]],
] as const) {
  test(`the end of a compaction ${name} covers nothing`, async () => {
    const log = host().start();
    await log.sync(info(), context(approval));
    for (const value of before) log.observe(value);
    await log.sync(info(), context(approval, assistant(32)));
    log.observe(ended(35));
    await log.sync(info(), context(compactedAt(30), assistant(40)));
    expect(await texts(log)).toEqual([]);
  });
}
