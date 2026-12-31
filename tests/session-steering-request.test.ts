import { describe, expect, test } from "bun:test";
import { normalizeV2Permission } from "../src/adapters/opencode/v2/permission-codec.ts";
import { steeringOf } from "../src/adapters/opencode/v2/session-steering.ts";
import type { SteeringKind } from "../src/kernel/session-steering.ts";

const S = "/api/session/ses_main";
const PROMPT = `POST ${S}/prompt`;

interface ApiInput {
  action: "opencode_api";
  resources: string[];
  sessionID: string;
  effect: "allow";
  metadata: { input: { method: string; url: string; body?: string } };
}

function api(
  resource: string,
  body?: string,
  sessionID = "ses_main",
): ApiInput {
  const space = resource.indexOf(" ");
  const method = resource.slice(0, space);
  const path = resource.slice(space + 1);
  return {
    action: "opencode_api",
    resources: [resource],
    sessionID,
    effect: "allow",
    metadata: {
      input: {
        method,
        url: `opencode://${path}`,
        ...(body === undefined ? {} : { body }),
      },
    },
  };
}

const scope = {
  reviewID: "review_codec",
  generation: "generation",
  directory: "/workspace",
  hostVersion: "2.0.22",
};
const EXACT = { code: "return 1" };

describe("steeringOf kinds", () => {
  const cases: Array<[string, string | undefined, SteeringKind]> = [
    [`POST ${S}/model`, '{"model":{"providerID":"p","id":"m"}}', "model"],
    [`POST ${S}/agent`, '{"agent":"build"}', "agent"],
    [`POST ${S}/prompt`, '{"text":"x"}', "prompt"],
    [`POST ${S}/command`, '{"text":"x"}', "command"],
    [`POST ${S}/synthetic`, '{"text":"x"}', "synthetic"],
    [`POST ${S}/form/form_1/reply`, '{"answer":{"a":"b"}}', "form-reply"],
    [`PATCH ${S}`, '{"metadata":{}}', "update"],
    [`DELETE ${S}`, undefined, "delete"],
    [`PATCH ${S}/inbox/msg_1`, '{"delivery":"steer"}', "inbox-update"],
    [`DELETE ${S}/inbox/msg_1`, undefined, "inbox-delete"],
  ];
  test.each(cases)("recognises %s as %s", (resource, body, kind) => {
    expect(steeringOf(api(resource, body))).toEqual({
      kind,
      ownSession: true,
      shownInFull: true,
    });
  });

  test.each([
    `GET ${S}`,
    `GET ${S}/model`,
    "POST /api/session",
    `POST ${S}/fork`,
    `POST ${S}/compact`,
    `POST ${S}/interrupt`,
    `POST ${S}/generate`,
    `POST ${S}/wait`,
    `POST ${S}/model/y`,
    `GET ${S}/inbox`,
    `PATCH ${S}/inbox/x/y`,
    `DELETE ${S}/form/form_1`,
  ])("does not treat %s as steering", (resource) => {
    expect(steeringOf(api(resource))).toBeUndefined();
  });

  test("another action is not steering", () => {
    const input = {
      ...api(`POST ${S}/model`, '{"model":{}}'),
      action: "shell",
    };
    expect(steeringOf(input)).toBeUndefined();
  });
});

describe("steeringOf title-only PATCH", () => {
  const escapedTitle = String.raw`{"\u0074itle":"New"}`;
  const cases: Array<[string, SteeringKind | undefined]> = [
    ['{"title":"New"}', undefined],
    ['{"title":"a","title":"b"}', undefined],
    [escapedTitle, undefined],
    ['{"title":"a","metadata":{}}', "update"],
    ['{"title":"a","metadata":{},"title":"b"}', "update"],
    ["{}", "update"],
    ['["title"]', "update"],
    ['"title"', "update"],
    ["not json", "update"],
  ];
  test.each(cases)("PATCH body %s gives %s", (body, kind) => {
    expect(steeringOf(api(`PATCH ${S}`, body))).toEqual(
      kind === undefined
        ? undefined
        : { kind, ownSession: true, shownInFull: true },
    );
  });

  test("a cut title body is an update, not shown in full", () => {
    expect(steeringOf(api(`PATCH ${S}`, '{"title":"aaa…'))).toEqual({
      kind: "update",
      ownSession: true,
      shownInFull: false,
    });
  });

  test("PATCH without a body is an update, not shown in full", () => {
    expect(steeringOf(api(`PATCH ${S}`))).toEqual({
      kind: "update",
      ownSession: true,
      shownInFull: false,
    });
  });
});

describe("steeringOf own session", () => {
  test("another session is not the own session", () => {
    expect(
      steeringOf(api("POST /api/session/ses_other/prompt", '{"text":"x"}')),
    ).toEqual({ kind: "prompt", ownSession: false, shownInFull: true });
  });

  test("an encoded session ID is decoded", () => {
    expect(
      steeringOf(api("POST /api/session/ses%5Fmain/prompt", '{"text":"x"}')),
    ).toEqual({ kind: "prompt", ownSession: true, shownInFull: true });
  });

  test("an unreadable session ID is not the own session and does not throw", () => {
    expect(() =>
      steeringOf(api("POST /api/session/ses_%E0/prompt", '{"text":"x"}')),
    ).not.toThrow();
    expect(
      steeringOf(api("POST /api/session/ses_%E0/prompt", '{"text":"x"}')),
    ).toEqual({ kind: "prompt", ownSession: false, shownInFull: true });
  });
});

describe("steeringOf shown in full", () => {
  test.each([
    ["a 500 character body", "x".repeat(500), true],
    ["an empty body", "", false],
    ["a cut body", `${"x".repeat(500)}…`, false],
    ["a bytes placeholder", "<47 bytes>", false],
    ["a longer bytes note", "<47 bytes> and more", true],
  ])("%s gives shownInFull %s", (_name, body, shownInFull) => {
    expect(steeringOf(api(PROMPT, body))).toEqual({
      kind: "prompt",
      ownSession: true,
      shownInFull,
    });
  });

  test("no body preview marks the request as not shown in full", () => {
    expect(steeringOf(api(PROMPT))?.shownInFull).toBe(false);
    for (const metadata of [{}, { input: "x" }]) {
      expect(steeringOf({ ...api(PROMPT), metadata })?.shownInFull).toBe(false);
    }
  });
});

test("the first matching steering resource decides the kind", () => {
  const steering = steeringOf({
    ...api(PROMPT, '{"text":"x"}'),
    resources: ["GET /api/session/ses_main", PROMPT, "GET /api/info"],
  });
  expect(steering?.kind).toBe("prompt");
  const afterTitle = steeringOf({
    ...api(PROMPT, '{"title":"New"}'),
    resources: [`PATCH ${S}`, PROMPT],
  });
  expect(afterTitle?.kind).toBe("prompt");
});

test("the codec carries the steering record and counts a cut body as incomplete", () => {
  const full = normalizeV2Permission(api(PROMPT, '{"text":"x"}'), scope, EXACT);
  expect(full.steering).toEqual({
    kind: "prompt",
    ownSession: true,
    shownInFull: true,
  });
  expect(full.actionEvidenceComplete).toBe(true);
  const cut = normalizeV2Permission(
    api(PROMPT, `${"x".repeat(500)}…`),
    scope,
    EXACT,
  );
  expect(cut.actionEvidenceComplete).toBe(false);
  const other = normalizeV2Permission(
    api("POST /api/session", `${"x".repeat(500)}…`),
    scope,
    EXACT,
  );
  expect("steering" in other).toBe(false);
  expect(other.actionEvidenceComplete).toBe(true);
});
