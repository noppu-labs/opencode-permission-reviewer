import { describe, expect, test } from "bun:test";
import {
  parseIntegerInput,
  parseNumberInput,
} from "../src/ui/permissions-menu-input.ts";

describe("number input", () => {
  test("parseNumberInput accepts a plain decimal", () => {
    expect(parseNumberInput("0.85")).toBe(0.85);
    expect(parseNumberInput(" 1 ")).toBe(1);
    expect(parseNumberInput("0")).toBe(0);
  });

  test("parseNumberInput refuses 0.5abc, 1e-1, -1, NaN, empty and blank", () => {
    for (const text of [
      "0.5abc",
      "1e-1",
      "-1",
      "+1",
      "NaN",
      "",
      "   ",
      ".5",
      "1.",
      "1,5",
      "0x10",
      "Infinity",
    ]) {
      expect(parseNumberInput(text)).toBeUndefined();
    }
  });

  test("a digit string too long for a number parses to Infinity for the guard to refuse", () => {
    expect(parseNumberInput("9".repeat(400))).toBe(Number.POSITIVE_INFINITY);
  });

  test("parseIntegerInput accepts digits only", () => {
    expect(parseIntegerInput("60000")).toBe(60000);
    expect(parseIntegerInput(" 5000 ")).toBe(5000);
  });

  test("parseIntegerInput refuses 60s, 6e4, 60000.5, 1_000 and empty", () => {
    for (const text of [
      "60s",
      "6e4",
      "60000.5",
      "1_000",
      "",
      " ",
      "-5",
      "1 000",
    ]) {
      expect(parseIntegerInput(text)).toBeUndefined();
    }
  });
});
