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

const expectNoLongPiece = (reason: string, key: string): void => {
  for (let i = 0; i + 6 <= key.length; i++) {
    expect(reason).not.toContain(key.slice(i, i + 6));
  }
};

const letterPairs = (length: number): string =>
  "aB".repeat(Math.ceil(length / 2)).slice(0, length);

const hex32 = "0123456789abcdef".repeat(2);
const dotKey = [hex32, mixed(16)].join(".");
const colonKey = [hex32, mixed(16)].join(":");
const slashKey = [
  letterPairs(13),
  ["aB".repeat(3), "1"].join(""),
  letterPairs(18),
].join("/");
const base64Key = [mixed(13), "+", mixed(8), "/", mixed(20), "="].join("");
const dashedSkKey = [
  "sk",
  mixed(4),
  mixed(4),
  mixed(4),
  mixed(4),
  mixed(4),
].join("-");
const googleKey = ["AIza", mixed(35)].join("");
const partialKeyWord = `ref=${googleKey}-tail`;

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
  ["dot separator", dotKey, dotKey],
  ["colon separator", colonKey, colonKey],
  ["slash pieces", slashKey, slashKey],
  ["base64", base64Key, base64Key],
  ["key=sk-", `key=${dashedSkKey}`, dashedSkKey],
  ["partly redacted word", partialKeyWord, googleKey],
] as Array<[string, string, string]>)(
  "a key split as %s is hidden whole",
  (_name, word, secret) => {
    const reason = modelErrorReason(`provider rejected ${word} now`);
    expect(reason).toBe(`${PREFIX}provider rejected [REDACTED:token] now`);
    expectNoLongPiece(reason, secret);
  },
);

test("a query value after ? is hidden whole", () => {
  const queryKey = mixed(16);
  const reason = modelErrorReason(
    `GET https://host.example/v1/models?key=${queryKey} failed`,
  );
  expect(reason).toBe(
    `${PREFIX}GET https://host.example/v1/models?[REDACTED:token] failed`,
  );
  expectNoLongPiece(reason, queryKey);
});

test("a key in a URL path is hidden", () => {
  const reason = modelErrorReason(`GET https://host.example/${hex32} failed`);
  expect(reason).toBe(
    `${PREFIX}GET https://host.example/[REDACTED:token] failed`,
  );
  expectNoLongPiece(reason, hex32);
});

test("a run of digits alone stays readable", () => {
  const digits = "0123456789".repeat(2);
  const message = `code ${digits} ok`;
  expect(modelErrorReason(message)).toBe(`${PREFIX}${message}`);
});

test("a run mixing letters and digits is hidden", () => {
  const run = "a1".repeat(10);
  const reason = modelErrorReason(`code ${run} ok`);
  expect(reason).toBe(`${PREFIX}code [REDACTED:token] ok`);
  expectNoLongPiece(reason, run);
});

test.each([
  "model claude-opus-4-6-20260205 not found",
  "deepseek-v4.1-flash-1017",
  "550e8400-e29b-41d4-a716-446655440000",
  "request (20000 tokens) exceeds the available context size (8192 tokens)",
  "connect ECONNREFUSED generativelanguage.googleapis.com:443",
  "POST https://openrouter.ai/api/v1/chat/completions failed",
  "http://127.0.0.1:11434/v1/chat/completions",
  "accounts/fireworks/models/llama-v3p1-405b-instruct",
  "anthropic.claude-3-5-sonnet-20241022-v2:0",
  "meta-llama/Llama-3.3-70B-Instruct-Turbo",
  "Qwen/Qwen2.5-Coder-32B-Instruct",
  "NousResearch/Hermes-4-70B",
  "HuggingFaceH4/zephyr-7b-beta",
  "HuggingFaceTB/SmolLM2-1.7B-Instruct",
  "/Users/me/PycharmProjects/models/qwen3.gguf",
  "Qwen/Qwen3-Coder-480B-A35B-Instruct-FP8",
  "nvidia/Llama-3_3-Nemotron-Super-49B-v1",
  "/Users/me/.config/opencode/opencode.json",
  "Is the server running?",
])("%p stays readable", (message) => {
  expect(modelErrorReason(message)).toBe(`${PREFIX}${message}`);
});

test("a long alphanumeric run is redacted in linear time", () => {
  const started = performance.now();
  const reason = modelErrorReason("a1".repeat(50_000));
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(reason).toBe(`${PREFIX}[REDACTED:token]`);
});

test("a key across the bound leaves nothing behind after redaction shrinks the text", () => {
  const key = ["sk", mixed(300)].join("-");
  const before = Array.from({ length: 13 }, () => key);
  const reason = modelErrorReason([...before, key].join(" "));
  const marker = "[REDACTED:openai]";
  expect(reason).toBe(
    `${PREFIX}${Array.from({ length: 13 }, () => marker).join(" ")}`,
  );
  expectNoLongPiece(reason, key);
});

const longToken = "token".repeat(80_000);
const longDots = "a.".repeat(200_000);
const longAlnum = "a1".repeat(200_000);

test.each([
  ["token", longToken, `${PREFIX}${longToken.slice(0, 297)}...`],
  ["a.", longDots, `${PREFIX}${longDots.slice(0, 297)}...`],
  ["a1", longAlnum, `${PREFIX}[REDACTED:token]`],
] as Array<[string, string, string]>)(
  "a long %s message stays under a second",
  (_label, message, expected) => {
    const started = performance.now();
    const reason = modelErrorReason(message);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(reason).toBe(expected);
  },
);

test.each(["", "  ", undefined, { a: 1 }])(
  "%p is an unknown error",
  (message) => {
    expect(modelErrorReason(message)).toBe(`${PREFIX}unknown error`);
  },
);
