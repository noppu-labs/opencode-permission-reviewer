import { describe, expect, test } from "bun:test";
import {
  SYSTEM_ONE_PROVIDERS,
  sameOrDatedModel,
} from "../../src/modules/config/models/system-one-providers.ts";
import { resolveConfig } from "../../src/modules/config/services/config.ts";
import { isSystemOneReviewerModel } from "../../src/modules/config/services/reviewer-model.ts";
import { parseSystemOneReview } from "../../src/modules/reviewer/services/review.ts";
import { createSystemOneInvoker } from "../../src/modules/reviewer/services/system-one-invoker.ts";
import {
  LIQUID_KEY,
  LIQUID_KEY_SHORT,
  OPENAI_KEY,
  OPENROUTER_KEY,
  OPENROUTER_KEY_SHORT,
  OPENROUTER_KEY_UPPERCASE,
} from "../fixtures/synthetic-secrets.ts";
import { response } from "./system-one-fixtures.ts";

async function withEnv<T>(
  values: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const previous: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(values)) {
    previous[name] = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await run();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const withModel = (model: string): ReturnType<typeof response> => ({
  ...response(),
  model,
});

const STATE = {
  trustedPolicy: { reviewer: "policy", tenant: "tenant" },
  untrustedEvidence: "evidence",
};

interface ProviderRow {
  model: string;
  keyEnv: string;
  key: string;
  url: string;
  returned: string;
  foreignReturned: string;
}

const openRouterRow = (
  model: string,
  returned: string,
  foreignReturned: string,
): ProviderRow => ({
  model,
  keyEnv: "OPENROUTER_API_KEY",
  key: OPENROUTER_KEY,
  url: "https://openrouter.ai/api/v1/systemone",
  returned,
  foreignReturned,
});

const goRow = (modelID: string, foreignReturned: string): ProviderRow => ({
  model: `opencode-go/${modelID}`,
  keyEnv: "OPENCODE_API_KEY",
  key: "synthetic-opencode-key",
  url: "https://opencode.ai/inference/go/systemone/v1/systemone",
  returned: modelID,
  foreignReturned,
});

describe("System One providers", () => {
  test.each([
    {
      model: "opencode/jev-1.13",
      keyEnv: "OPENCODE_API_KEY",
      key: "synthetic-opencode-key",
      url: "https://opencode.ai/zen/v1/systemone",
      returned: "jev-1.13",
      foreignReturned: "d1",
    },
    {
      model: "typesafe-ai/jev-1.13.0",
      keyEnv: "TYPESAFE_API_KEY",
      key: "synthetic-typesafe-key",
      url: "https://api.typesafe.ai/v1/systemone",
      returned: "jev-1.13.0",
      foreignReturned: "d1",
    },
    {
      model: "commandcode/typesafe/jev",
      keyEnv: "CMD_API_KEY",
      key: "synthetic-commandcode-key",
      url: "https://api.commandcode.ai/provider/v1/systemone",
      returned: "typesafe/jev",
      foreignReturned: "jev-1.13",
    },
    {
      model: "liquid-ai/d1",
      keyEnv: "LIQUID_API_KEY",
      key: LIQUID_KEY,
      url: "https://api.liquid.ai/decisions/v1/systemone",
      returned: "d1",
      foreignReturned: "jev-1.14",
    },
    {
      model: "liquid-ai/d1-ultra",
      keyEnv: "LIQUID_API_KEY",
      key: LIQUID_KEY,
      url: "https://api.liquid.ai/decisions/v1/systemone",
      returned: "d1-ultra",
      foreignReturned: "jev-1.14",
    },
    {
      model: "baseten/decision-models/baseten-elephant-9b-latest",
      keyEnv: "BASETEN_API_KEY",
      key: "synthetic-baseten-key",
      url: "https://inference.baseten.co/v1/systemone",
      returned: "decision-models/baseten-elephant-9b-latest",
      foreignReturned: "jev-1.14",
    },
    {
      model: "baseten/decision-models/baseten-mammoth-27b-latest",
      keyEnv: "BASETEN_API_KEY",
      key: "synthetic-baseten-key",
      url: "https://inference.baseten.co/v1/systemone",
      returned: "decision-models/baseten-mammoth-27b-latest",
      foreignReturned: "jev-1.14",
    },
    {
      model: "subq/subq-snap-1.3",
      keyEnv: "SUBQ_API_KEY",
      key: "synthetic-subq-key",
      url: "https://api.subq.ai/v1/systemone",
      returned: "subq-snap-1.3",
      foreignReturned: "subq-snap-latest",
    },
    openRouterRow(
      "openrouter/typesafe/jev-1.14",
      "typesafe/jev-1.14-20261014",
      "typesafe/jev-1.13-20260917",
    ),
    openRouterRow(
      "openrouter/~typesafe/jev-latest",
      "typesafe/jev-1.14-20261014",
      "liquid/d1-20260930",
    ),
    openRouterRow(
      "openrouter/liquid/d1-ultra",
      "liquid/d1-ultra-20261015",
      "liquid/d1-ultra-2026101",
    ),
    openRouterRow(
      "openrouter/perplexity/pplx-decider-v1.2",
      "perplexity/pplx-decider-v1.2-20261001",
      "perplexity/pplx-decider-flash-v1.2-20261001",
    ),
    openRouterRow(
      "openrouter/cloudflare/clef",
      "cloudflare/clef",
      "cloudflare/clef-flash",
    ),
    openRouterRow(
      "openrouter/cloudflare/clef:nitro",
      "cloudflare/clef-20261009",
      "cloudflare/clef-flash-20261009",
    ),
    goRow("jev-1.14", "jev-1.16"),
    goRow("jev-1.16", "gemini-decision-1"),
    goRow("gemini-decision-1", "gemini-decision-2"),
    goRow("gemini-decision-2", "jev-1.16"),
    goRow("gpt-6-luna-decision", "gpt-6-luna"),
  ])(
    "routes $model",
    async ({ model, keyEnv, key, url, returned, foreignReturned }) => {
      expect(isSystemOneReviewerModel(model)).toBe(true);
      await withEnv(
        { [keyEnv]: key, TYPESAFE_BASE_URL: undefined },
        async () => {
          const config = resolveConfig({ model });
          const calls: Array<{ url: string; init: RequestInit }> = [];
          const invoke = createSystemOneInvoker(config, async (input, init) => {
            calls.push({ url: String(input), init: init ?? {} });
            return Response.json(withModel(returned));
          });
          await invoke(STATE, new AbortController().signal);
          expect(calls).toHaveLength(1);
          expect(calls[0]?.url).toBe(url);
          expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe(
            `Bearer ${key}`,
          );
          expect(
            parseSystemOneReview(withModel(returned), config),
          ).toBeDefined();
          expect(
            parseSystemOneReview(withModel(foreignReturned), config),
          ).toBeUndefined();
        },
      );
    },
  );

  test("OpenCode Go models outside the decision families stay chat reviewers", () => {
    for (const id of [
      "deepseek-v4-flash",
      "gpt-6-luna",
      "gemini-4-argon",
      "subq-savant-1.4-free",
      "jev-latest",
      "gemini-decision-latest",
      "typesafe/jev-1.16",
      "openai/gpt-6-luna-decision",
      "gpt-6-luna-decisions",
    ])
      expect(isSystemOneReviewerModel(`opencode-go/${id}`)).toBe(false);
    for (const id of [
      "jev-1.17",
      "jev-1.17-free",
      "gemini-decision-3",
      "gpt-7-luna-decision",
    ])
      expect(isSystemOneReviewerModel(`opencode-go/${id}`)).toBe(true);
    expect(
      resolveConfig({
        model: "opencode-go/jev-1.16",
        escalationReviewer: { model: "opencode-go/deepseek-v4-flash" },
      }).escalationReviewer?.model,
    ).toBe("opencode-go/deepseek-v4-flash");
  });

  test("OpenCode Go rejects a model whose ID only starts with the requested one", () => {
    const config = resolveConfig({ model: "opencode-go/gemini-decision-1" });
    expect(
      parseSystemOneReview(withModel("gemini-decision-10"), config),
    ).toBeUndefined();
  });

  test("OpenCode Go accepts a dated response model", () => {
    const config = resolveConfig({ model: "opencode-go/jev-1.16" });
    expect(
      parseSystemOneReview(withModel("jev-1.16-20261201"), config),
    ).toBeDefined();
  });

  test("accepts Liquid and Baseten models by family", () => {
    for (const model of [
      "liquid-ai/d1",
      "liquid-ai/d1.2-ultra",
      "liquid-ai/d1.3-ultra",
      "baseten/decision-models/baseten-joey-2b-latest",
      "baseten/decision-models/baseten-a-new-model-latest",
    ])
      expect(isSystemOneReviewerModel(model)).toBe(true);
  });

  test("rejects another model's answer from the same provider", () => {
    for (const [model, returned] of [
      ["liquid-ai/d1", "d1-ultra"],
      ["liquid-ai/d1-ultra", "d1"],
      [
        "baseten/decision-models/baseten-elephant-9b-latest",
        "decision-models/baseten-mammoth-27b-latest",
      ],
      [
        "baseten/decision-models/baseten-mammoth-27b-latest",
        "decision-models/baseten-elephant-9b-latest",
      ],
    ] as const)
      expect(
        parseSystemOneReview(withModel(returned), resolveConfig({ model })),
      ).toBeUndefined();
  });

  test("rejects models outside the Liquid and Baseten families", () => {
    for (const model of ["liquid-ai/other", "baseten/other-model"])
      expect(isSystemOneReviewerModel(model)).toBe(false);
  });

  test("accepts SubQ Snap by family and latest alias, rejects Savant and unknown ids", () => {
    for (const model of [
      "subq/subq-snap-1.3",
      "subq/subq-snap-latest",
      "subq/subq-snap-9.9",
    ])
      expect(isSystemOneReviewerModel(model)).toBe(true);
    for (const model of ["subq/subq-savant-1.4", "subq/other-model"])
      expect(isSystemOneReviewerModel(model)).toBe(false);
  });

  test("never sends a Liquid key with the wrong shape", async () => {
    await withEnv({ LIQUID_API_KEY: LIQUID_KEY_SHORT }, async () => {
      const calls: string[] = [];
      const create = (): unknown =>
        createSystemOneInvoker(
          resolveConfig({ model: "liquid-ai/d1" }),
          async (input) => {
            calls.push(String(input));
            return Response.json(withModel("d1"));
          },
        );
      expect(create).toThrow(
        'LIQUID_API_KEY is not a Liquid AI key (expected the "liquid_" prefix)',
      );
      let message = "";
      try {
        create();
      } catch (error) {
        message = String(error);
      }
      expect(message).not.toContain(LIQUID_KEY_SHORT);
      expect(calls).toHaveLength(0);
    });
  });
});

describe("OpenRouter System One provider", () => {
  const openrouter = SYSTEM_ONE_PROVIDERS.openrouter;

  test("non-decision OpenRouter models stay on the reasoning reviewer", () => {
    for (const model of [
      "openrouter/anthropic/claude-sonnet-5",
      "openrouter/liquid/lfm-2.5-24b-a2b",
      "openrouter/typesafe/jev-router",
      "openrouter/unknown/model",
    ])
      expect(isSystemOneReviewerModel(model)).toBe(false);
    expect(
      resolveConfig({
        model: "opencode/jev-1.13",
        escalationReviewer: { model: "openrouter/anthropic/claude-sonnet-5" },
      }).escalationReviewer?.model,
    ).toBe("openrouter/anthropic/claude-sonnet-5");
  });

  test("an OpenRouter decision model is not an escalation reviewer", () => {
    expect(
      resolveConfig({
        model: "opencode/jev-1.13",
        escalationReviewer: { model: "openrouter/typesafe/jev-1.14" },
      }).escalationReviewer,
    ).toBeUndefined();
  });

  test("liquid and baseten accept a dated response model, not another model", () => {
    const liquid = SYSTEM_ONE_PROVIDERS["liquid-ai"];
    expect(liquid?.acceptsResponse("d1.2", "d1.2-20261201")).toBe(true);
    expect(liquid?.acceptsResponse("d1.2", "d1.2")).toBe(true);
    expect(liquid?.acceptsResponse("d1.2", "d1.3-20261201")).toBe(false);
    expect(liquid?.acceptsResponse("d1.2", "d1.2-2026120")).toBe(false);
    const baseten = SYSTEM_ONE_PROVIDERS.baseten;
    expect(
      baseten?.acceptsResponse(
        "decision-models/baseten-a",
        "decision-models/baseten-a-20261201",
      ),
    ).toBe(true);
    expect(
      baseten?.acceptsResponse(
        "decision-models/baseten-a",
        "decision-models/baseten-b",
      ),
    ).toBe(false);
    expect(
      SYSTEM_ONE_PROVIDERS.subq?.acceptsResponse(
        "subq-snap-1.3",
        "subq-snap-1.3-20261201",
      ),
    ).toBe(false);
  });

  test("sameOrDatedModel escapes the model id and needs eight digits", () => {
    expect(sameOrDatedModel("d1.2", "d1x2")).toBe(false);
    expect(sameOrDatedModel("d1.2", "d1.2-20261201")).toBe(true);
    expect(sameOrDatedModel("d1.2", "d1.2-20261201x")).toBe(false);
  });

  test("openrouter accepts later liquid families but not a bare d10", () => {
    for (const model of [
      "openrouter/liquid/d2",
      "openrouter/liquid/d2.1",
      "openrouter/liquid/d3-beta",
      "openrouter/~liquid/d2-latest",
    ])
      expect(isSystemOneReviewerModel(model)).toBe(true);
    for (const model of [
      "openrouter/liquid/d10",
      "openrouter/liquid/d2-latest",
    ])
      expect(isSystemOneReviewerModel(model)).toBe(false);
  });

  test("an unlisted family release is System One", () => {
    expect(isSystemOneReviewerModel("openrouter/typesafe/jev-1.15")).toBe(true);
    expect(isSystemOneReviewerModel("openrouter/liquid/d1.2")).toBe(true);
    expect(isSystemOneReviewerModel("openrouter/liquid/d10")).toBe(false);
  });

  test("a family id counts only in a form the response check can answer", () => {
    for (const model of [
      "openrouter/typesafe/jev-1.15:free",
      "openrouter/~typesafe/jev-latest:nitro",
      "openrouter/liquid/d1",
      "openrouter/liquid/d1-mini:free",
      "openrouter/~liquid/d1.2-latest",
    ])
      expect(isSystemOneReviewerModel(model)).toBe(true);
    for (const model of [
      "openrouter/~typesafe/jev-1.14",
      "openrouter/typesafe/jev-latest",
      "openrouter/typesafe/jev-1.14-latest",
      "openrouter/~liquid/d1",
      "openrouter/liquid/d1-latest",
      "openrouter/~liquid/d10-latest",
    ])
      expect(isSystemOneReviewerModel(model)).toBe(false);
  });

  test("an id listed with its own tag keeps its entry", () => {
    expect(openrouter?.incompatibleReason?.("respan/span-01-lite:free")).toBe(
      "requires a different state shape",
    );
    expect(openrouter?.incompatibleReason?.("respan/span-01:free")).toBe(
      "requires a different state shape",
    );
    expect(openrouter?.incompatibleReason?.("cloudflare/clef:nitro")).toBe(
      undefined,
    );
  });

  test("routing suffixes are stripped for the response check", () => {
    expect(
      openrouter?.acceptsResponse("liquid/d1:free", "liquid/d1-20260930"),
    ).toBe(true);
    expect(
      openrouter?.acceptsResponse(
        "cloudflare/clef:nitro",
        "cloudflare/clef-20261009",
      ),
    ).toBe(true);
    expect(
      openrouter?.acceptsResponse(
        "cloudflare/clef:nitro",
        "cloudflare/clef-flash-20261009",
      ),
    ).toBe(false);
  });

  test("the base is matched literally, not as a pattern", () => {
    expect(
      openrouter?.acceptsResponse("liquid/d1.1", "liquid/d1x1-20261001"),
    ).toBe(false);
    expect(
      openrouter?.acceptsResponse("~liquid/d1-latest", "liquid/d1-20261001"),
    ).toBe(true);
    expect(
      openrouter?.acceptsResponse("~liquid/d1-latest", "liquid/d10-20261001"),
    ).toBe(false);
  });

  test.each([
    // Slugs OpenRouter returned for these aliases on 2026-12-22 (v1.3: 2026-12-08).
    [
      "~perplexity/guardian-decider-latest",
      "perplexity/guardian-1-decider-20261216",
      true,
    ],
    ["~liquid/d1-ultra-latest", "liquid/d1.3-ultra-20261130", true],
    ["~liquid/d1-latest", "liquid/d1.3-20261210", true],
    [
      "~google/gemini-decision-latest",
      "google/gemini-decision-2-20261215",
      true,
    ],
    ["~typesafe/jev-latest", "typesafe/jev-1.16-20261216", true],
    [
      "~perplexity/pplx-decider-flash-latest:free",
      "perplexity/pplx-decider-flash-v1.3-20261112",
      true,
    ],
    // Another model of the same vendor, or the same name at another vendor.
    ["~liquid/d1-ultra-latest", "liquid/d1.3-20261210", false],
    ["~liquid/d1-ultra-latest", "liquid/d10-ultra-20261210", false],
    [
      "~perplexity/guardian-decider-latest",
      "perplexity/pplx-decider-v1.3-20261112",
      false,
    ],
    [
      "~perplexity/guardian-decider-latest",
      "perplexity/guardian-lite-decider-20261216",
      false,
    ],
    [
      "~perplexity/guardian-decider-latest",
      "other/guardian-1-decider-20261216",
      false,
    ],
  ])("the alias %s answered by %s is accepted: %p", (alias, returned, ok) =>
    expect(
      SYSTEM_ONE_PROVIDERS.openrouter?.acceptsResponse(alias, returned),
    ).toBe(ok),
  );

  test.each([
    "openrouter/scaledown/classify-1",
    "openrouter/scaledown/classify-1:nitro",
  ])("incompatible model %s never reaches the network", async (model) => {
    await withEnv({ OPENROUTER_API_KEY: OPENROUTER_KEY }, async () => {
      const calls: string[] = [];
      expect(isSystemOneReviewerModel(model)).toBe(true);
      expect(() =>
        createSystemOneInvoker(resolveConfig({ model }), async (input) => {
          calls.push(String(input));
          return Response.json(withModel("scaledown/classify-1"));
        }),
      ).toThrow(
        `${model} is known to reject the reviewer's request (accepts only plain-string instructions and criteria)`,
      );
      expect(calls).toHaveLength(0);
    });
  });

  test.each([
    ["an OpenAI key", OPENAI_KEY],
    ["uppercase hex", OPENROUTER_KEY_UPPERCASE],
    ["63 hex characters", OPENROUTER_KEY_SHORT],
  ])("a malformed key (%s) is never sent", async (_label, key) => {
    await withEnv({ OPENROUTER_API_KEY: key }, async () => {
      const calls: string[] = [];
      const create = (): unknown =>
        createSystemOneInvoker(
          resolveConfig({ model: "openrouter/typesafe/jev-1.14" }),
          async (input) => {
            calls.push(String(input));
            return Response.json(withModel("typesafe/jev-1.14-20261014"));
          },
        );
      expect(create).toThrow(
        'OPENROUTER_API_KEY is not an OpenRouter key (expected the "sk-or-v1-" prefix)',
      );
      let message = "";
      try {
        create();
      } catch (error) {
        message = String(error);
      }
      expect(message).not.toContain(key);
      expect(calls).toHaveLength(0);
    });
  });
});
