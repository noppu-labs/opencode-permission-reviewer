import { describe, expect, test } from "bun:test";
import {
  createUiStatus,
  decodeUiStatus,
  encodeUiStatus,
  type ReviewUiStatus,
} from "../src/modules/status/models/ui-protocol.ts";
import { createServerUiStatus } from "../src/modules/status/services/ui-action-segments.ts";
import {
  fitStatus,
  MAX_STATUS_BYTES,
} from "../src/modules/status/services/ui-status-extras.ts";
import { FIND_COMMAND } from "./action-fixtures.ts";
import { decision, request } from "./helpers.ts";

/** A character JSON escapes to six bytes. */
const ESCAPED = "\u0001";
const CJK = "界";
const options = {
  model: "openai/gpt-6-luna",
  variant: "max",
  timeoutMs: 120_000,
  emittedAt: 1,
};

const jsonBytes = (value: unknown): number =>
  Buffer.byteLength(JSON.stringify(value), "utf8");

/** The status decodes back to itself and fits the cap. */
function expectFits(status: ReviewUiStatus): void {
  expect(jsonBytes(status)).toBeLessThanOrEqual(MAX_STATUS_BYTES);
  expect(decodeUiStatus(encodeUiStatus(status))).toEqual(status);
}

describe("whole-status size fit", () => {
  test("a status under the cap comes back as the same object", () => {
    const status = createUiStatus(request(), "denied", {
      ...options,
      reason: "Concrete reason",
      decision: decision("deny"),
      configWarnings: ["a warning"],
    });
    expect(fitStatus(status)).toBe(status);
    expect(status.reason).toBe("Concrete reason");
    expect(status.decision?.rationale).toBe(
      "The action has unsafe unrequested effects.",
    );
    expectFits(status);
  });

  test("a 2000-character reason of escaped characters is shortened to fit", () => {
    const status = createUiStatus(request(), "denied", {
      ...options,
      reason: ESCAPED.repeat(2_000),
      decision: decision("deny"),
    });
    expect(status.reason).toEndWith("…");
    expect(status.reason?.slice(0, -1)).toBe(
      ESCAPED.repeat((status.reason?.length ?? 0) - 1),
    );
    expect(status.reason?.length).toBeGreaterThan(1_000);
    expect(status.decision?.rationale).toBe("…");
    expectFits(status);
  });

  test("cuts the reason by no more than the overflow needs", () => {
    const base = createUiStatus(request(), "denied", options);
    const room = MAX_STATUS_BYTES - jsonBytes({ ...base, reason: "" });
    const status = fitStatus({ ...base, reason: "r".repeat(room + 1) });
    expect(status.reason).toBe(`${"r".repeat(room - 3)}…`);
    expect(jsonBytes(status)).toBe(MAX_STATUS_BYTES);
  });

  test("a 2000-character CJK reason and rationale shorten the rationale first", () => {
    const status = createUiStatus(request(), "denied", {
      ...options,
      reason: CJK.repeat(2_000),
      decision: decision("deny", { rationale: CJK.repeat(2_000) }),
    });
    const rationale = status.decision?.rationale ?? "";
    expect(rationale).toEndWith("…");
    expect(rationale.slice(0, -1)).toBe(CJK.repeat(rationale.length - 1));
    expect(status.reason).toBe(CJK.repeat(2_000));
    expectFits(status);
  });

  test("a 2000-character escaped rationale is shortened before a shorter reason", () => {
    const reason = CJK.repeat(300);
    const status = createUiStatus(request(), "denied", {
      ...options,
      reason,
      decision: decision("deny", { rationale: ESCAPED.repeat(2_000) }),
    });
    const rationale = status.decision?.rationale ?? "";
    expect(status.reason).toBe(reason);
    expect(rationale).toEndWith("…");
    expect(rationale.slice(0, -1)).toBe(ESCAPED.repeat(rationale.length - 1));
    expect(rationale.length).toBeGreaterThan(1_000);
    expectFits(status);
  });

  test("shortens the reason once the rationale is used up", () => {
    const status = createUiStatus(request(), "denied", {
      ...options,
      reason: ESCAPED.repeat(2_000),
      decision: decision("deny", { rationale: ESCAPED.repeat(2_000) }),
    });
    expect(status.decision?.rationale).toBe("…");
    expect(status.reason).toEndWith("…");
    expect(status.reason?.length).toBeGreaterThan(1_000);
    expectFits(status);
  });

  test("cuts 4-byte characters on code-point boundaries", () => {
    const astral = "😀".repeat(4_000);
    const status = fitStatus({
      ...createUiStatus(request(), "denied", options),
      reason: astral,
      decision: decision("deny", { rationale: astral }),
    });
    expect(status.decision?.rationale).toBe("…");
    expect(status.reason).toEndWith("😀…");
    const reason = status.reason ?? "";
    expect(Buffer.from(reason, "utf8").toString("utf8")).toBe(reason);
    expectFits(status);
  });

  test("leaves a reason of at most three UTF-8 bytes as it is", () => {
    const input = {
      ...createUiStatus(request({ id: "i".repeat(13_000) }), "denied", options),
      reason: "ok",
      decision: decision("deny", { rationale: "x", script_analysis: "y" }),
    };
    const fitted = fitStatus(input);
    expect(jsonBytes(fitted)).toBeGreaterThan(MAX_STATUS_BYTES);
    expect(jsonBytes(fitted)).toBeLessThanOrEqual(jsonBytes(input));
    expect(fitted.reason).toBe("ok");
    expect(fitted.decision?.rationale).toBe("x");
    expect(fitted.decision?.script_analysis).toBe("y");
  });

  test("a status still over the cap after the fit comes back no larger", () => {
    const input = {
      ...createUiStatus(request({ id: "i".repeat(13_000) }), "denied", options),
      reason: ESCAPED.repeat(2_000),
      decision: decision("deny", {
        rationale: ESCAPED.repeat(2_000),
        script_analysis: ESCAPED.repeat(1_500),
      }),
    };
    expect(jsonBytes(fitStatus(input))).toBeLessThanOrEqual(jsonBytes(input));
  });

  test("a script analysis whose saving covers the overflow keeps its start", () => {
    const analysis = ESCAPED.repeat(1_500);
    const reason = "Concrete reason";
    const make = (id: string): ReviewUiStatus =>
      createUiStatus(request({ id }), "denied", {
        ...options,
        reason,
        decision: decision("deny", {
          rationale: "No.",
          script_analysis: analysis,
        }),
      });
    const status = make(
      "i".repeat(MAX_STATUS_BYTES - jsonBytes(make("")) + 100),
    );
    const shortened = status.decision?.script_analysis ?? "";
    expect(status.reason).toBe(reason);
    expect(status.decision?.rationale).toBe("No.");
    expect(shortened).toEndWith("…");
    expect(shortened.length).toBeGreaterThan(1);
    expect(shortened.slice(0, -1)).toBe(ESCAPED.repeat(shortened.length - 1));
    expectFits(status);
  });

  test("a maximal script analysis of escaped characters is shortened before the reason", () => {
    const status = createUiStatus(
      request({ metadata: { command: ESCAPED.repeat(500) } }),
      "denied",
      {
        model: ESCAPED.repeat(200),
        variant: ESCAPED.repeat(100),
        timeoutMs: 120_000,
        emittedAt: 1,
        decidedBy: ESCAPED.repeat(200),
        reason: ESCAPED.repeat(2_000),
        decision: decision("deny", {
          rationale: ESCAPED.repeat(2_000),
          script_analysis: ESCAPED.repeat(1_500),
        }),
      },
    );
    const reason = status.reason ?? "";
    expect(status.decision?.rationale).toBe("…");
    expect(status.decision?.script_analysis).toBe("…");
    expect(reason).toEndWith("…");
    expect(reason.length).toBeGreaterThan(1);
    expect(reason.slice(0, -1)).toBe(ESCAPED.repeat(reason.length - 1));
    expectFits(status);
  });

  test("full config lists, segments and long text: lists go first, then the segments as a whole, then the rationale is shortened", () => {
    const list = (tag: string): string[] =>
      Array.from({ length: 5 }, (_, i) => `${tag}${i}${CJK.repeat(190)}`);
    const status = createServerUiStatus(
      request({ metadata: { command: FIND_COMMAND } }),
      "denied",
      {
        ...options,
        reason: CJK.repeat(2_000),
        decision: decision("deny", { rationale: CJK.repeat(2_000) }),
        configWarnings: list("w"),
        configDegraded: list("d"),
      },
    );
    expect(status.configWarnings).toEqual([
      "5 more config warnings; run doctor",
    ]);
    expect(status.configDegraded).toEqual(["5 more reasons; run doctor"]);
    expect("actionSegments" in status).toBe(false);
    expect(status.decision?.rationale).toEndWith("…");
    expect(status.reason).toBe(CJK.repeat(2_000));
    expectFits(status);
  });

  test("config entries dropped to fit are counted, warnings first", () => {
    const lists = {
      configWarnings: ["w0", "w1", "4 more config warnings; run doctor"],
      configDegraded: ["d0", "d1"],
    };
    const base = {
      ...createUiStatus(request(), "denied", options),
      ...lists,
      reason: "",
    };
    const over = (excess: number): ReviewUiStatus =>
      fitStatus({
        ...base,
        reason: "r".repeat(MAX_STATUS_BYTES - jsonBytes(base) + excess),
      });
    expect(over(0)).toMatchObject(lists);
    expect(over(1)).toMatchObject({
      configWarnings: ["w0", "5 more config warnings; run doctor"],
      configDegraded: ["d0", "d1"],
    });
    expect(over(6)).toMatchObject({
      configWarnings: ["6 more config warnings; run doctor"],
      configDegraded: ["d0", "d1"],
    });
    const all = over(200);
    expect(all.configWarnings).toEqual(["6 more config warnings; run doctor"]);
    expect(all.configDegraded).toEqual(["2 more reasons; run doctor"]);
    expect(all.reason).toEndWith("…");
    for (const status of [over(1), over(6), all]) expectFits(status);
  });
});
