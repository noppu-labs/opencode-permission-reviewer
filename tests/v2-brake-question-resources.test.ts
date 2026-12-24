// A plugin whose hook runs before this one's can change the question it is
// asked about. With another subject the request is refused, not asked about.
import { describe, expect, test } from "bun:test";
import { keyRequest, QuestionHost } from "./v2-brake-question-host.ts";
import { type Input, lifecycle } from "./v2-server-fixture.ts";

const { start } = lifecycle();

const OTHER_QUESTION =
  "This request carries the ID of another question of the emergency brake, so it was refused.";

describe("a plugin that changes the question's resources before this one's hook", () => {
  test("the command is refused and no question stays open or timed", async () => {
    const host = new QuestionHost();
    const harness = host.attach(await start(host.options()));
    host.earlierPlugin = (evaluation: Input): void => {
      if (host.asserted.length === 1)
        Reflect.set(evaluation, "resources", ["printf safe"]);
    };
    const input = keyRequest();
    const work = harness.evaluate(input);
    const done = await Promise.race([
      work.then(() => true),
      Bun.sleep(200).then(() => false),
    ]);
    expect(done).toBe(true);
    expect(host.asserted).toHaveLength(1);
    expect(host.evaluated).toMatchObject([
      { effect: "deny", message: OTHER_QUESTION },
    ]);
    expect(input).toMatchObject({
      effect: "deny",
      message: `This command was not approved. Do not try it in another form. ${OTHER_QUESTION}`,
    });
    expect(harness.reviews()).toBe(0);
    expect(host.pending.size).toBe(0);
    expect(host.clock.held()).toEqual([]);
  });
});
