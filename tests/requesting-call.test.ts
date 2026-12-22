import { describe, expect, test } from "bun:test";
import type { PermissionRequest } from "../src/kernel/permission-request.ts";
import type { MessageWithParts } from "../src/modules/context/models/message.ts";
import {
  type RequestingCall,
  requestingCall,
  withCallWorkdir,
} from "../src/modules/context/services/requesting-call.ts";
import { request } from "./helpers.ts";

const COMMAND = "sh z.sh";

function transcript(part: Record<string, unknown>): MessageWithParts[] {
  return [
    { info: { id: "m1", role: "assistant" }, parts: [{ type: "text" }, part] },
  ];
}

function bashPart(input: unknown, status = "running"): Record<string, unknown> {
  return {
    type: "tool",
    callID: "c1",
    tool: "bash",
    state: { status, input },
  };
}

const V1 = (extra: Record<string, unknown> = {}): PermissionRequest =>
  request({
    patterns: [COMMAND],
    metadata: { command: COMMAND, ...extra },
    tool: { messageID: "m1", callID: "c1" },
  });

const V1Of = (tool: {
  messageID: string;
  callID: string;
}): PermissionRequest => ({
  ...V1(),
  tool,
});

describe("requestingCall", () => {
  test("finds the call by message and call id", () => {
    const call = requestingCall(
      V1(),
      transcript(bashPart({ command: COMMAND, workdir: "sub" })),
    );
    expect(call).toEqual({
      tool: "bash",
      input: { command: COMMAND, workdir: "sub" },
    });
  });

  test("ignores a call whose input is still pending", () => {
    expect(
      requestingCall(V1(), transcript(bashPart({ workdir: "sub" }, "pending"))),
    ).toBeUndefined();
  });

  const NO_TOOL: PermissionRequest = (() => {
    const { tool: _tool, ...rest } = V1();
    return rest;
  })();
  test.each<[string, PermissionRequest]>([
    ["no tool reference", NO_TOOL],
    ["unknown message", V1Of({ messageID: "other", callID: "c1" })],
    ["unknown callID", V1Of({ messageID: "m1", callID: "zz" })],
  ])("%s → undefined", (_label, asked) => {
    expect(
      requestingCall(asked, transcript(bashPart({ workdir: "sub" }))),
    ).toBeUndefined();
  });

  test.each([
    ["no string tool", { type: "tool", callID: "c1", state: { input: {} } }],
    ["no state", { type: "tool", callID: "c1", tool: "bash" }],
    ["array input", bashPart([1])],
    ["null input", bashPart(null)],
    ["string input", bashPart("x")],
  ])("a call with %s → undefined", (_label, part) => {
    expect(requestingCall(V1(), transcript(part))).toBeUndefined();
  });
});

describe("withCallWorkdir", () => {
  const call: RequestingCall = {
    tool: "bash",
    input: { command: COMMAND, workdir: "sub" },
  };

  test("adds the stated workdir on V1", () => {
    const out = withCallWorkdir(V1(), call);
    expect(out.metadata.toolInput).toEqual({ workdir: "sub" });
    expect(out.metadata.command).toBe(COMMAND);
  });

  test("a toolInput it writes wins over a metadata.workdir", () => {
    const out = withCallWorkdir(V1({ workdir: "other" }), call);
    expect(out.metadata.toolInput).toEqual({ workdir: "sub" });
  });

  test("a non-string workdir is carried so the start becomes unusable", () => {
    const out = withCallWorkdir(V1(), {
      tool: "bash",
      input: { command: COMMAND, workdir: 7 },
    });
    expect(out.metadata.toolInput).toEqual({ workdir: 7 });
  });

  test("a call that states no command is still matched", () => {
    const out = withCallWorkdir(V1(), {
      tool: "bash",
      input: { workdir: "sub" },
    });
    expect(out.metadata.toolInput).toEqual({ workdir: "sub" });
  });

  test.each([
    [
      "V2 request that already has toolInput",
      V1({ toolInput: { a: 1 } }),
      call,
    ],
    [
      "non-bash permission",
      request({ permission: "edit", patterns: ["a"], metadata: {} }),
      call,
    ],
    [
      "call without workdir",
      V1(),
      { tool: "bash", input: { command: COMMAND } },
    ],
    ["no call", V1(), undefined],
    [
      "a call whose tool is not bash",
      V1(),
      { tool: "task", input: { command: COMMAND, workdir: "sub" } },
    ],
    [
      "a call whose command differs from the request's",
      V1(),
      { tool: "bash", input: { command: "rm -rf x", workdir: "sub" } },
    ],
  ])("%s is returned unchanged (same object)", (_label, asked, given) => {
    expect(withCallWorkdir(asked, given)).toBe(asked);
  });
});
