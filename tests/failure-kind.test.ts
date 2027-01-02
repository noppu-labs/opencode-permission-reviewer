import { describe, expect, test } from "bun:test";
import { formatFailureReason } from "../src/modules/decision/failure-reason.ts";
import { SYSTEM_ONE_PARTIAL_REASON } from "../src/modules/decision/whole-prompt.ts";
import { failureKind } from "../src/modules/status/models/failure-kind.ts";

function named(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

describe("failure kind", () => {
  test.each<[string, string | undefined]>([
    [
      "reasoning reviewer failed (TimeoutError): The operation timed out.",
      "timeout",
    ],
    [
      "System One reviewer failed (Error): Reviewer timed out after 90000ms",
      "timeout",
    ],
    ["System One reviewer failed (Error): Missing provider key", "error"],
    [
      "System One reviewer failed (Error): Missing provider key in the response",
      "error",
    ],
    [
      "System One reviewer failed (Error): Missing OPENCODE_API_KEY for System One reviewer opencode/jev-1.13-free",
      "no key",
    ],
    [
      "System One reviewer failed (Error): Missing API key for System One reviewer my/jev",
      "no key",
    ],
    [
      "System One reviewer failed (Error): Missing credentials for my-gateway/decision-1: the variable named by systemOneProvider.apiKeyEnv (MY_KEY) is not set in the OpenCode server's environment",
      "no key",
    ],
    [
      "System One reviewer failed (Error): Missing base URL for my-gateway/decision-1: set systemOneProvider.baseURL",
      "no setting",
    ],
    [
      "System One reviewer failed (Error): Missing systemOneProvider for my-gateway/decision-1",
      "no setting",
    ],
    [
      "reasoning reviewer failed (ClientError, reason=Transport): Transport",
      "client",
    ],
    ["reasoning reviewer failed (UnknownError): boom", "unknown"],
    ["review failed: unknown error", undefined],
    ["System One escalated the request.", undefined],
    ["", undefined],
  ])("reads %p as %p", (reason, kind) => {
    expect(failureKind(reason)).toBe(kind);
  });

  test("reads back what formatFailureReason writes", () => {
    expect(
      failureKind(
        formatFailureReason(
          "reasoning reviewer",
          named("TimeoutError", "slow"),
        ),
      ),
    ).toBe("timeout");
    expect(
      failureKind(
        formatFailureReason("System One reviewer", named("AbortError", "stop")),
      ),
    ).toBe("abort");
  });

  test("reads a whole-prompt failure as too long", () => {
    expect(
      failureKind(
        `System One reviewer failed (Error): ${SYSTEM_ONE_PARTIAL_REASON}`,
      ),
    ).toBe("too long");
  });

  test.each([
    ["APIConnectionError", "transport"],
    ["RateLimitError", "rate-limit"],
    ["InternalServerError", "server"],
    ["AuthenticationError", "auth"],
    ["APIUserAbortError", "abort"],
    ["constructor", "constructor"],
  ])("reads the SDK's %p as %p", (name, kind) => {
    expect(
      failureKind(formatFailureReason("System One reviewer", named(name, "x"))),
    ).toBe(kind);
  });
});
