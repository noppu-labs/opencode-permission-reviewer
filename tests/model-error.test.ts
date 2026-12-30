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

const mixed = (length: number, seed = "a1B2c3D4e5"): string =>
  seed.repeat(Math.ceil(length / seed.length)).slice(0, length);

const serviceAccountBody = (() => {
  const chars = [...mixed(64)];
  chars[20] = "-";
  chars[40] = "_";
  return chars.slice(0, 60).join("");
})();

const tokenKeys: Array<[string, string]> = [
  ["OpenAI-shaped", `sk-${mixed(22)}`],
  ["sk with separators", ["sk", mixed(8), mixed(8), mixed(6)].join("-")],
  ["gsk", `gsk_${mixed(48)}`],
  ["hf", `hf_${mixed(34)}`],
  ["service account", `sk-svcacct-${serviceAccountBody}`],
  ["hex", "0123456789abcdef".repeat(2)],
];

test.each(tokenKeys)("a provider's %s token is hidden whole", (_name, key) => {
  const reason = modelErrorReason(`provider rejected key ${key} now`);
  expect(reason).toBe(`${PREFIX}provider rejected key [REDACTED:token] now`);
  expect(reason).not.toContain(key);
});

test.each([
  "model claude-opus-4-6-20260205 not found",
  "deepseek-v4.1-flash-1017",
  "550e8400-e29b-41d4-a716-446655440000",
  "request (20000 tokens) exceeds the available context size (8192 tokens)",
])("%p stays readable", (message) => {
  expect(modelErrorReason(message)).toBe(`${PREFIX}${message}`);
});

test("a long alphanumeric run is redacted in linear time", () => {
  const started = performance.now();
  const reason = modelErrorReason("a1".repeat(50_000));
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(reason).toBe(`${PREFIX}[REDACTED:token]`);
});

test.each(["", "  ", undefined, { a: 1 }])(
  "%p is an unknown error",
  (message) => {
    expect(modelErrorReason(message)).toBe(`${PREFIX}unknown error`);
  },
);
