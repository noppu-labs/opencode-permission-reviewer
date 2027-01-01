import { describe, expect, test } from "bun:test";
import { loadLayers } from "./config-layer-fixtures.ts";

function loadedVariant(
  global: unknown,
  project: unknown,
): { model: string; variant: string } {
  const { config } = loadLayers({
    global,
    project,
    trust: "unknown",
    printConfigWarnings: false,
  });
  return { model: config.model, variant: config.variant };
}

describe("the config loader resolves the variant for the merged model", () => {
  test.each([
    [{ model: "session" }, {}, "session", "default"],
    [{ model: "session", variant: "high" }, {}, "session", "high"],
    [{ model: "session", variant: "medium" }, {}, "session", "medium"],
    [{ model: "a/b" }, {}, "a/b", "medium"],
    [{}, {}, "session", "default"],
    [{ variant: "high" }, {}, "session", "high"],
    [{ variant: "medium" }, {}, "session", "medium"],
    [{ model: "a/b", variant: "" }, {}, "a/b", "medium"],
    [{ model: "a/" }, {}, "session", "default"],
    [{ model: "session" }, { variant: "high" }, "session", "default"],
    [{ model: "a/b" }, { variant: "high" }, "a/b", "medium"],
    [{}, { model: "a/b", variant: "high" }, "session", "default"],
    [{ model: "a/b" }, { model: "session" }, "a/b", "medium"],
    [{ model: "session" }, { model: "a/b" }, "session", "default"],
  ])(
    "global %j and project %j resolve %s with variant %s",
    (global, project, model, variant) => {
      expect(loadedVariant(global, project)).toEqual({ model, variant });
    },
  );

  test("trusted inline model chooses the variant for the merged model", () => {
    expect(
      loadLayers({
        global: { model: "a/b" },
        inline: { model: "session" },
        trust: "trusted",
        printConfigWarnings: false,
      }).config,
    ).toMatchObject({ model: "session", variant: "default" });
    expect(
      loadLayers({
        global: { model: "a/b", variant: "high" },
        inline: { model: "session" },
        trust: "trusted",
        printConfigWarnings: false,
      }).config,
    ).toMatchObject({ model: "session", variant: "high" });
  });
});
