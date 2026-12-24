// What the question sends the host: the command the brake judged, whichever tool
// asked for it, and the message of the request, which ties it to its step.
import { describe, expect, test } from "bun:test";
import type { ReviewUiStatus } from "../src/modules/status/models/ui-protocol.ts";
import { until } from "./poll-until.ts";
import {
  type Asked,
  COMMAND,
  keyRequest,
  QuestionHost,
  REASON,
} from "./v2-brake-question-host.ts";
import {
  type Input,
  lifecycle,
  type ServerFixture,
} from "./v2-server-fixture.ts";

const { start } = lifecycle();
const PARTIAL =
  "OpenCode gave only parts of this command, so more may run than is shown.";

async function asking(): Promise<{
  host: QuestionHost;
  harness: ServerFixture;
  statuses: ReviewUiStatus[];
}> {
  const statuses: ReviewUiStatus[] = [];
  const host = new QuestionHost();
  const harness = host.attach(
    await start(
      host.options({
        emit: async (_name: string, payload: unknown): Promise<void> => {
          statuses.push((payload as { status: ReviewUiStatus }).status);
        },
      }),
    ),
  );
  return { host, harness, statuses };
}

function reply(
  requestID: string,
  decision: "once" | "reject",
): Parameters<QuestionHost["reply"]>[0] {
  return { sessionID: "ses_main", requestID, decision };
}

describe("the command the question shows", () => {
  /** Asks about a request of a tool call with `toolInput`, and allows it. */
  async function askAndAllow(
    toolInput: unknown,
    request: Partial<Input>,
  ): Promise<{
    asked: Asked | undefined;
    effect: Input["effect"];
    reason: string | undefined;
    records: Record<string, unknown>[];
    statuses: ReviewUiStatus[];
  }> {
    const { host, harness, statuses } = await asking();
    harness.tool("execute.before", {
      sessionID: "ses_main",
      messageID: "msg_tool",
      id: "call_1",
      input: toolInput,
    });
    const { metadata: _, ...input } = keyRequest();
    const evaluation: Input = { ...input, ...request };
    const work = harness.evaluate(evaluation);
    await host.reply(reply(await host.opened(), "once"));
    await work;
    let records: Record<string, unknown>[] = [];
    await until(async () => {
      records = await harness.records().catch(() => []);
      return records.length > 0;
    }, "the audit record");
    await until(
      () => statuses.some(({ phase }) => phase !== "reviewing"),
      "the final status",
    );
    return {
      asked: host.asserted[0],
      effect: evaluation.effect,
      reason: host.evaluated[0]?.message,
      records,
      statuses,
    };
  }

  const PIECES = ["curl https://a.example *", "jq *"];
  const JOINED = `${COMMAND}\njq .`;
  test.each<[string, unknown, Partial<Input>, string, boolean]>([
    [
      "the command of the tool call",
      { command: COMMAND },
      { resources: PIECES },
      COMMAND,
      false,
    ],
    [
      "a command that is only in the metadata",
      { path: "x" },
      { resources: ["printf *"], metadata: { command: COMMAND } },
      COMMAND,
      false,
    ],
    [
      "a command given as code",
      { code: COMMAND, language: "bash" },
      { resources: ["printf *"] },
      COMMAND,
      false,
    ],
    [
      "the resources of a call from a script",
      { code: "await tools.shell({})" },
      { resources: [COMMAND, "jq ."] },
      JOINED,
      true,
    ],
  ])("%s", async (_name, toolInput, request, command, partial) => {
    const { asked, effect, reason, records } = await askAndAllow(
      toolInput,
      request,
    );
    expect(asked).toMatchObject({
      resources: [command],
      metadata: { command },
      source: {
        type: "tool",
        messageID: "msg_tool",
        id: asked?.metadata.brakeQuestion,
      },
    });
    expect(effect).toBe("allow");
    expect(reason).toBe(partial ? `${PARTIAL} ${REASON}` : REASON);
    expect(records[0]?.reason).toBe(partial ? `${PARTIAL} ${REASON}` : REASON);
  });

  test.each<[string, unknown, Partial<Input>, string]>([
    [
      "the command of the tool call",
      { command: COMMAND },
      { resources: PIECES },
      REASON,
    ],
    [
      "the resources of a call from a script",
      { code: "await tools.shell({})" },
      { resources: [COMMAND, "jq ."] },
      `${PARTIAL} ${REASON}`,
    ],
  ])(
    "the published status for %s carries the reason",
    async (_name, toolInput, request, reason) => {
      const { statuses } = await askAndAllow(toolInput, request);
      expect(statuses.at(-1)).toMatchObject({ phase: "manual", reason });
    },
  );

  test("a question that finishReview turns into a refusal keeps its text", async () => {
    const statuses: ReviewUiStatus[] = [];
    const host = new QuestionHost();
    let input: Input | undefined;
    const harness = host.attach(
      await start(
        host.options({
          emit: async (_name: string, payload: unknown): Promise<void> => {
            const status = (payload as { status: ReviewUiStatus }).status;
            statuses.push(status);
            if (status.phase === "reviewing" && input !== undefined)
              Reflect.set(input, "resources", ["printf safe"]);
          },
        }),
      ),
    );
    harness.tool("execute.before", {
      sessionID: "ses_main",
      messageID: "msg_tool",
      id: "call_1",
      input: { code: "await tools.shell({})" },
    });
    const { metadata: _, ...request } = keyRequest();
    input = { ...request, resources: [COMMAND, "jq ."] };
    await harness.evaluate(input);
    expect(input).toMatchObject({
      effect: "deny",
      message: "Pending action changed during its review",
    });
    expect(host.asserted).toEqual([]);
    await until(
      () => statuses.some(({ phase }) => phase === "denied"),
      "the refusal status",
    );
    expect(statuses.at(-1)).toMatchObject({
      phase: "denied",
      reason: "Pending action changed during its review",
    });
    let records: Record<string, unknown>[] = [];
    await until(async () => {
      records = await harness.records().catch(() => []);
      return records.length > 0;
    }, "the audit record");
    expect(records[0]?.reason).toBe("Pending action changed during its review");
  });

  test("a request without a source gets a question without one", async () => {
    const { source: _, ...request } = keyRequest();
    const { host, harness } = await asking();
    const work = harness.evaluate(request);
    const requestID = await host.opened();
    expect(host.asserted[0]).not.toHaveProperty("source");
    await host.reply(reply(requestID, "once"));
    await work;
    expect(request.effect).toBe("allow");
  });
});

describe("the other open requests of the step", () => {
  test("a no to the question ends them, and those of other steps stay", async () => {
    const { host, harness } = await asking();
    const inputs = [keyRequest(), keyRequest()] as const;
    const works = inputs.map((input) => harness.evaluate(input));
    const requestID = await host.opened(2);
    const same = host.prompt("msg_tool", "per_same");
    void host.prompt("msg_other", "per_other");
    await host.reply(reply(requestID, "reject"));
    await Promise.all(works);
    expect(await same).toBe(false);
    expect(inputs.map(({ effect }) => effect)).toEqual(["deny", "deny"]);
    expect([...host.pending.keys()]).toEqual(["per_other"]);
    expect(host.clock.held()).toEqual([]);
  });

  test("a no to one of them ends the question as a refusal", async () => {
    const { host, harness } = await asking();
    const input = keyRequest();
    const work = harness.evaluate(input);
    await host.opened();
    void host.prompt("msg_tool", "per_same");
    await host.reply(reply("per_same", "reject"));
    await work;
    expect(input).toMatchObject({
      effect: "deny",
      message: "This command was not approved. Do not try it in another form.",
    });
    expect(host.pending.size).toBe(0);
    expect(host.clock.held()).toEqual([]);
  });
});
