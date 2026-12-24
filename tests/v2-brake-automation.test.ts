// Nobody watches the runs of an automation, so the brake asks no question about
// one. OpenCode asks once when a shell automation is created and evaluates no
// later run; each run of a code automation has its own tool calls evaluated.
import { expect, test } from "bun:test";
import {
  DEFAULT_EMERGENCY_BRAKE,
  type EmergencyBrakeSettings,
} from "../src/kernel/emergency-brake-settings.ts";
import type { LiveSettings } from "../src/modules/config/models/live-keys.ts";
import { COMMAND, keyRequest, QuestionHost } from "./v2-brake-question-host.ts";
import {
  type FixtureOptions,
  type Input,
  lifecycle,
  type ServerFixture,
} from "./v2-server-fixture.ts";

const { start, quietErrors } = lifecycle();

const REFUSED =
  "Emergency brake: command appears to export credential material through a network utility.";
const BRAKE_ON = {
  current: (): EmergencyBrakeSettings => DEFAULT_EMERGENCY_BRAKE,
};
const UNREADABLE = {
  current: (): LiveSettings => {
    throw new Error("live settings unreadable");
  },
};

async function asking(
  more: FixtureOptions = {},
): Promise<{ host: QuestionHost; harness: ServerFixture }> {
  const host = new QuestionHost();
  const harness = host.attach(await start(host.options(more)));
  return { host, harness };
}

function automation(unattended: unknown): Input {
  return {
    ...keyRequest(),
    metadata: {
      automation: "nightly",
      trigger: { type: "interval" },
      unattended,
      command: COMMAND,
    },
  };
}

test.each<[string, FixtureOptions]>([
  ["the rule on ask", {}],
  ["the rule on", { brakeSettings: BRAKE_ON }],
  ["the rule on ask and no host connection", { connectionError: true }],
  ["the rule on ask and no live settings", { liveSettings: UNREADABLE }],
])("with %s, an automation's command is refused", async (_name, more) => {
  quietErrors();
  const { host, harness } = await asking(more);
  const input = automation(true);
  await harness.evaluate(input);
  expect(input).toMatchObject({ effect: "deny", message: REFUSED });
  expect(host.asserted).toEqual([]);
});

test.each([undefined, false, "true"])(
  "the same command with unattended %p is asked about",
  async (unattended) => {
    const { host, harness } = await asking();
    const input = automation(unattended);
    const work = harness.evaluate(input);
    const requestID = await host.opened();
    await host.reply({ sessionID: "ses_main", requestID, decision: "once" });
    await work;
    expect(input.effect).toBe("allow");
  },
);

/** The shell call of a run, with the ID OpenCode gives the calls of a message. */
function callOf(messageID: string): Input {
  return { ...keyRequest(), source: { type: "tool", messageID, id: "call_1" } };
}

test.each<[string, FixtureOptions]>([
  ["msg_aut_0197a1b2c3d4AbCdEfGhIjKlMn_1", {}],
  ["msg_aut_0197a1b2c3d4AbCdEfGhIjKlMn_1203", {}],
  ["msg_aut_0197a1b2c3d4AbCdEfGhIjKlMn_1", { connectionError: true }],
  ["msg_aut_0197a1b2c3d4AbCdEfGhIjKlMn_1", { liveSettings: UNREADABLE }],
  ["msg_aut_", {}],
  ["msg_aut_other", {}],
])("a tool call of the message %s is refused", async (messageID, more) => {
  quietErrors();
  const { host, harness } = await asking(more);
  const input = callOf(messageID);
  await harness.evaluate(input);
  expect(input).toMatchObject({ effect: "deny", message: REFUSED });
  expect(host.asserted).toEqual([]);
});

test.each([
  "msg_0197a1b2c3d4AbCdEfGhIjKlMn",
  "msg_0197a1b2c3d4aut_EfGhIjKlMn",
  "msg_0197a1b2c3d4AbCdEfGhIjKlMn_7",
  "msg_a0197a1b2c3dAbCdEfGhIjKlMn",
])("a tool call of the message %s is asked about", async (messageID) => {
  const { host, harness } = await asking();
  const input = callOf(messageID);
  const work = harness.evaluate(input);
  const requestID = await host.opened();
  await host.reply({ sessionID: "ses_main", requestID, decision: "once" });
  await work;
  expect(input.effect).toBe("allow");
});

test("with no rule on ask, a failing host connection still refuses the brake's finding", async () => {
  const { harness } = await asking({
    connectionError: true,
    brakeSettings: BRAKE_ON,
  });
  const input = automation(true);
  await harness.evaluate(input);
  expect(input).toMatchObject({ effect: "deny", message: REFUSED });
  expect(harness.reviews()).toBe(0);
  expect((await harness.rpc.status()).connection).toBe("not-probed");
});
