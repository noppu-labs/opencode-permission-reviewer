import { describe, expect, test } from "bun:test";
import {
  createUiStatus,
  type ReviewUiStatus,
} from "../src/modules/status/models/ui-protocol.ts";
import { joinPluginMessage } from "../src/modules/status/services/ui-status-extras.ts";
import { parseUiStatus } from "../src/modules/status/services/ui-status-parse.ts";
import { manualToast } from "../src/ui/manual-toast.ts";
import { request } from "./helpers.ts";
import "./tui-loader.ts";

const { brakeQuestionReason }: typeof import("../src/ui/brake-question.tsx") =
  await import("../src/ui/brake-question.tsx");
type OpenRequest = import("../src/ui/brake-question.tsx").OpenPermission;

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
