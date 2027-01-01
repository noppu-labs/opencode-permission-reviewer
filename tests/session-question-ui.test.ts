import { describe, expect, test } from "bun:test";
import {
  createUiStatus,
  type ReviewUiStatus,
} from "../src/modules/status/models/ui-protocol.ts";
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

const sessionQuestion = (
  message = REASON,
  id = "per_session",
): OpenRequest => ({
  id,
  metadata: { required: true, sessionQuestion: "question-id" },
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
});
