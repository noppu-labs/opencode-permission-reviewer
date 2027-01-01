import { expect, test } from "bun:test";
import { modelLookupTimeoutMs } from "../src/modules/review/services/model-window.ts";

function timeout(remainingMs: number, cap?: number): number {
  const attempt = { remainingMs: (): number => remainingMs };
  return cap === undefined
    ? modelLookupTimeoutMs(attempt)
    : modelLookupTimeoutMs(attempt, cap);
}

test.each([
  { name: "300,000 ms left", left: 300_000, cap: undefined, expected: 10_000 },
  {
    name: "300,000 ms left with a cap of 20,000",
    left: 300_000,
    cap: 20_000,
    expected: 10_000,
  },
  { name: "5,000 ms left", left: 5_000, cap: undefined, expected: 500 },
  { name: "1,234 ms left", left: 1_234, cap: undefined, expected: 123 },
  { name: "0 ms left", left: 0, cap: undefined, expected: 1 },
  {
    name: "300,000 ms left with a cap of 200",
    left: 300_000,
    cap: 200,
    expected: 200,
  },
])("model lookup timeout: $name is $expected", ({ left, cap, expected }) => {
  expect(timeout(left, cap)).toBe(expected);
});
