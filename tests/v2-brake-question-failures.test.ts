// A review that fails before the policy was checked: the brake's question opens,
// unless an enforced rule could have denied the command.
import { expect, test } from "bun:test";
import type { LiveSettings } from "../src/modules/config/models/live-keys.ts";
import { keyRequest, QuestionHost, REASON } from "./v2-brake-question-host.ts";
import { type FixtureOptions, lifecycle } from "./v2-server-fixture.ts";

const { start, quietErrors } = lifecycle();

const unreadable = {
  current: (): LiveSettings => {
    throw new Error("live settings unreadable");
  },
};
const FAILURES: [string, FixtureOptions][] = [
  ["host connection", { connectionError: true }],
  ["session lookup", { sessionError: new Error("no session") }],
  ["evidence", { contextError: new Error("no context") }],
  ["live settings", { liveSettings: unreadable }],
];
test.each(FAILURES)(
  "a failing %s refuses when an enforced rule may deny",
  async (_name, more) => {
    quietErrors();
    const host = new QuestionHost();
    const harness = host.attach(
      await start(
        host.options({
          ...more,
          config: {
            enforcementMode: "enforce",
            policyRules: [
              {
                id: "never",
                source: "global",
                effect: "deny",
                reason: "never",
                when: { networkObserved: true },
              },
            ],
          },
        }),
      ),
    );
    const input = keyRequest();
    await harness.evaluate(input);
    expect(input).toMatchObject({
      effect: "deny",
      message:
        "Emergency brake: refused without a question, because your policy rules could not be checked and one of them may deny this command.",
    });
    expect(host.asserted).toEqual([]);
  },
);

test.each(FAILURES)(
  "a failing %s still ends in this question",
  async (_name, more) => {
    quietErrors();
    const host = new QuestionHost();
    const harness = host.attach(await start(host.options(more)));
    const input = keyRequest();
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    expect(input).toMatchObject({ effect: "deny", message: REASON });
    await host.reply({ sessionID: "ses_main", requestID, decision: "once" });
    await work;
    expect(input.effect).toBe("allow");
  },
);
