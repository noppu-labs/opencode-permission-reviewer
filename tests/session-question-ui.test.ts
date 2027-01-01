import { describe, expect, test } from "bun:test";
import {
  createUiStatus,
  type ReviewUiStatus,
} from "../src/modules/status/models/ui-protocol.ts";
import { joinPluginMessage } from "../src/modules/status/services/plugin-message.ts";
import { parseUiStatus } from "../src/modules/status/services/ui-status-parse.ts";
import { manualToast } from "../src/ui/manual-toast.ts";
import { request } from "./helpers.ts";
import "./tui-loader.ts";

const { brakeQuestionReason }: typeof import("../src/ui/brake-question.tsx") =
  await import("../src/ui/brake-question.tsx");
type OpenRequest = import("../src/ui/open-requests.ts").OpenPermission;

const REASON =
  "This request changes a session or an automation, so the user decides.";
const FALLBACK =
  "The reviewer could not decide. This permission now needs your approval.";
const OUR_REASON = "The reviewer would allow this, but you decide on it.";
const MESSAGE = "Local guard: confirm.";

const sessionQuestion = (
  message = REASON,
  id = "per_session",
): OpenRequest => ({
  id,
  sessionID: "ses_main",
  metadata: { required: true, sessionQuestion: "question-id" },
  message,
});

const ordinaryQuestion = (
  message = joinPluginMessage(OUR_REASON, MESSAGE),
  sessionID = "ses_main",
  id = "per_ordinary",
): OpenRequest => ({
  id,
  sessionID,
  metadata: { command: "printf safe" },
  message,
});

const pluginQuestion = (message = REASON, id = "per_plugin"): OpenRequest => ({
  id,
  sessionID: "ses_main",
  metadata: { required: true, pluginQuestion: "question-id" },
  message,
});

function manual(extra: Partial<ReviewUiStatus>): ReviewUiStatus {
  return {
    ...createUiStatus(request(), "manual", {
      model: "fixture/reviewer",
      variant: "medium",
      timeoutMs: 10_000,
    }),
    ...extra,
  };
}

function ordinaryStatus(extra: Partial<ReviewUiStatus> = {}): ReviewUiStatus {
  return manual({
    reason: OUR_REASON,
    pluginMessage: MESSAGE,
    ...extra,
  });
}

describe("the session question in the UI", () => {
  test("the toast names the session decision, shows the reason and lasts 30 seconds", () => {
    expect(
      manualToast(
        manual({ resolution: "session-question", reason: REASON }),
        FALLBACK,
      ),
    ).toEqual({
      variant: "warning",
      title: "Session change: your decision",
      message: REASON,
      duration: 30_000,
    });
  });

  test("the reason line recognises a session question and needs required and a message", () => {
    expect(brakeQuestionReason([sessionQuestion()])).toBe(REASON);
    for (const request of [
      { ...sessionQuestion(), metadata: { sessionQuestion: "question-id" } },
      {
        ...sessionQuestion(),
        metadata: { required: false, sessionQuestion: "question-id" },
      },
      sessionQuestion(""),
    ])
      expect(brakeQuestionReason([request])).toBeUndefined();
    expect(
      brakeQuestionReason([
        sessionQuestion(),
        sessionQuestion("Another reason", "per_2"),
      ]),
    ).toBeUndefined();
  });

  test("the UI status accepts the session-question resolution", () => {
    const status = manual({ resolution: "session-question", reason: REASON });
    expect(parseUiStatus(status)).toEqual(status);
  });

  test("the reason line recognises an ordinary question matched with a manual status", () => {
    const status = ordinaryStatus();
    expect(brakeQuestionReason([ordinaryQuestion()], [status])).toBe(
      joinPluginMessage(OUR_REASON, MESSAGE),
    );
  });

  test("the reason line cuts our reason to 300 characters before the message", () => {
    const reason = "r".repeat(400);
    const message = joinPluginMessage(reason, MESSAGE);
    expect(
      brakeQuestionReason(
        [ordinaryQuestion(message)],
        [ordinaryStatus({ reason })],
      ),
    ).toBe(joinPluginMessage(`${"r".repeat(299)}…`, MESSAGE));
  });

  test("the reason line ignores a status of another session, text or phase", () => {
    const status = ordinaryStatus();
    expect(
      brakeQuestionReason(
        [ordinaryQuestion(joinPluginMessage(OUR_REASON, MESSAGE), "ses_other")],
        [status],
      ),
    ).toBeUndefined();
    expect(
      brakeQuestionReason([ordinaryQuestion("Another text")], [status]),
    ).toBeUndefined();
    expect(
      brakeQuestionReason(
        [ordinaryQuestion()],
        [ordinaryStatus({ phase: "denied" })],
      ),
    ).toBeUndefined();
  });

  test("the reason line appears only when every waiting question has the same line", () => {
    const status = ordinaryStatus();
    const plain: OpenRequest = {
      ...ordinaryQuestion("A plain request", "ses_main", "per_plain"),
    };
    expect(
      brakeQuestionReason([ordinaryQuestion(), plain], [status]),
    ).toBeUndefined();
    expect(
      brakeQuestionReason(
        [
          ordinaryQuestion(),
          ordinaryQuestion(
            joinPluginMessage(OUR_REASON, MESSAGE),
            "ses_main",
            "per_2",
          ),
        ],
        [status],
      ),
    ).toBe(joinPluginMessage(OUR_REASON, MESSAGE));
  });
});

describe("where an ordinary question's line counts", () => {
  const LINE_A = joinPluginMessage("Reason A.", "Guard A.");
  const LINE_B = joinPluginMessage("Reason B.", "Guard B.");
  const statusA = manual({
    sessionID: "ses_a",
    reason: "Reason A.",
    pluginMessage: "Guard A.",
  });
  const statusB = manual({
    sessionID: "ses_b",
    reason: "Reason B.",
    pluginMessage: "Guard B.",
  });
  const statuses = [statusA, statusB];
  const questionA = ordinaryQuestion(LINE_A, "ses_a", "per_a");
  const questionB = ordinaryQuestion(LINE_B, "ses_b", "per_b");
  const plain: OpenRequest = {
    id: "per_plain",
    sessionID: "ses_plain",
    metadata: { command: "printf harmless" },
    message: "A plain request",
  };

  test("an ordinary question needs the first open request to give the same line", () => {
    expect(brakeQuestionReason([questionA], statuses, [questionA])).toBe(
      LINE_A,
    );
    expect(
      brakeQuestionReason([questionA], statuses, [questionB]),
    ).toBeUndefined();
    expect(brakeQuestionReason([questionB], statuses, [questionB])).toBe(
      LINE_B,
    );
    expect(
      brakeQuestionReason([questionA], statuses, [
        { ...plain, id: "per_plain_first" },
      ]),
    ).toBeUndefined();
    expect(
      brakeQuestionReason([questionA], statuses, [
        { ...questionA, id: "per_dup" },
      ]),
    ).toBe(LINE_A);
  });

  test("an ordinary question keeps a line that the prompted requests share", () => {
    const open = [questionB, questionA];
    expect(
      brakeQuestionReason([questionA], statuses, open, "first-open"),
    ).toBeUndefined();
    expect(brakeQuestionReason([questionA], statuses, open, "prompted")).toBe(
      LINE_A,
    );
    expect(
      brakeQuestionReason([questionA, questionB], statuses, open, "prompted"),
    ).toBeUndefined();
    expect(
      brakeQuestionReason(
        [questionA, plain],
        statuses,
        [questionA, plain],
        "prompted",
      ),
    ).toBeUndefined();
  });

  test("an own question keeps its line beside an ordinary one", () => {
    const own = sessionQuestion("Own reason.");
    expect(
      brakeQuestionReason([own], [ordinaryStatus()], [ordinaryQuestion()]),
    ).toBe("Own reason.");
    expect(
      brakeQuestionReason([ordinaryQuestion()], [ordinaryStatus()], [own]),
    ).toBeUndefined();
  });

  test("a plugin question keeps its line although the first open request is another one", () => {
    const own = pluginQuestion("Own reason.");
    expect(
      brakeQuestionReason([own], [ordinaryStatus()], [ordinaryQuestion()]),
    ).toBe("Own reason.");
    expect(
      brakeQuestionReason([ordinaryQuestion()], [ordinaryStatus()], [own]),
    ).toBeUndefined();
  });
});

describe("the plugin question in the UI", () => {
  test("the toast names another plugin's ask, shows the reason and lasts 30 seconds", () => {
    expect(
      manualToast(
        manual({ resolution: "plugin-question", reason: REASON }),
        FALLBACK,
      ),
    ).toEqual({
      variant: "warning",
      title: "Another plugin asks: your decision",
      message: REASON,
      duration: 30_000,
    });
  });

  test("the reason line recognises a plugin question and needs required and a message", () => {
    expect(brakeQuestionReason([pluginQuestion()])).toBe(REASON);
    for (const request of [
      { ...pluginQuestion(), metadata: { pluginQuestion: "question-id" } },
      {
        ...pluginQuestion(),
        metadata: { required: false, pluginQuestion: "question-id" },
      },
      pluginQuestion(""),
    ])
      expect(brakeQuestionReason([request])).toBeUndefined();
    expect(
      brakeQuestionReason([
        pluginQuestion(),
        pluginQuestion("Another reason", "per_2"),
      ]),
    ).toBeUndefined();
  });

  test("the UI status accepts the plugin-question resolution", () => {
    const status = manual({ resolution: "plugin-question", reason: REASON });
    expect(parseUiStatus(status)).toEqual(status);
  });
});
