import { expect, test } from "bun:test";
import { modelErrorReason } from "../src/modules/decision/model-error.ts";

const PREFIX = "The reviewer's model could not answer: ";
const KEY = `sk-${"a1B2".repeat(10)}`;

test("a provider's message loses its secrets", () => {
  expect(modelErrorReason(`Incorrect key provided: ${KEY}.`)).toBe(
    `${PREFIX}Incorrect key provided: [REDACTED:openai].`,
  );
});

test("a key at the cut leaves no part behind", () => {
  expect(modelErrorReason(`${"x ".repeat(140)}${KEY}`)).not.toContain("sk-");
});

test("a long message is cut to 300 characters", () => {
  const reason = modelErrorReason("x".repeat(10_000));
  expect(reason).toBe(`${PREFIX}${"x".repeat(297)}...`);
});

test.each(["", "  ", undefined, { a: 1 }])(
  "%p is an unknown error",
  (message) => {
    expect(modelErrorReason(message)).toBe(`${PREFIX}unknown error`);
  },
);
