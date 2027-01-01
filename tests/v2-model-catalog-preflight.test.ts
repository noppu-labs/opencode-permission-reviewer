import { expect, test } from "bun:test";
import type { V2HostApi } from "../src/adapters/opencode/v2/host-api.ts";
import {
  findCatalogModel,
  type ListedModel,
} from "../src/adapters/opencode/v2/v2-model-catalog.ts";
import {
  assertReviewerLocation,
  catalogModelFacts,
} from "../src/adapters/opencode/v2/v2-review-preflight.ts";
import {
  MODEL_DEFAULT_VARIANT,
  type ReviewerConfig,
} from "../src/kernel/reviewer-config.ts";
import { ReviewAttempt } from "../src/modules/review/services/review-attempt.ts";
import { config } from "./helpers.ts";

const DIRECTORY = "/workspace/operational";

function locationClient(modelList: unknown): V2HostApi {
  return {
    mcp: {
      list: async (input: { location: { directory: string } }) => ({
        location: input.location,
        data: [],
      }),
    },
    model: {
      list: async (): Promise<unknown> => modelList,
    },
  } as unknown as V2HostApi;
}

async function checkLocation(
  modelList: unknown,
  overrides: Partial<ReviewerConfig> = {},
): Promise<{ variant: string | undefined }> {
  const attempt = new ReviewAttempt("generation_fixture", 5000);
  try {
    return await assertReviewerLocation(
      locationClient(modelList),
      DIRECTORY,
      attempt,
      { providerID: "fixture", modelID: "reviewer" },
      config({
        model: "fixture/reviewer",
        variant: "max",
        outputFormat: "json_schema",
        ...overrides,
      }),
      attempt.signal,
    );
  } finally {
    attempt.close("finished");
  }
}

test("a fixed model takes its variant and tools from catalogModelFacts", async () => {
  const list = {
    data: [
      {
        providerID: "fixture",
        id: "reviewer",
        capabilities: { tools: true },
        variants: [{ id: "high" }],
      },
    ],
  };
  expect(await checkLocation(list, { variant: "high" })).toEqual({
    variant: "high",
  });
  const toolless = {
    data: [
      {
        providerID: "fixture",
        id: "reviewer",
        capabilities: { tools: false },
        variants: [{ id: "high" }],
      },
    ],
  };
  await expect(checkLocation(toolless, { variant: "high" })).rejects.toThrow(
    "Reviewer model does not support structured tool output",
  );
});

test("a fixed model with default variant sends none when the list names it", async () => {
  const list = {
    data: [
      {
        providerID: "fixture",
        id: "reviewer",
        capabilities: { tools: true },
        variants: [{ id: "default" }, { id: "max" }],
      },
    ],
  };
  expect(await checkLocation(list, { variant: MODEL_DEFAULT_VARIANT })).toEqual(
    { variant: undefined },
  );
});

test("a missing variant with another name still fails", async () => {
  const list = {
    data: [
      {
        providerID: "fixture",
        id: "reviewer",
        capabilities: { tools: true },
        variants: [{ id: "max" }],
      },
    ],
  };
  await expect(checkLocation(list, { variant: "high" })).rejects.toThrow(
    'Reviewer variant "high" is unavailable (model offers: max)',
  );
});

test("malformed catalog fields for a fixed model follow catalogModelFacts", async () => {
  const malformed = {
    data: [
      {
        providerID: "fixture",
        id: "reviewer",
        capabilities: "broken",
        variants: "broken",
        limit: [],
      },
    ],
  };
  await expect(checkLocation(malformed)).rejects.toThrow(
    'Reviewer variant "max" is unavailable (model has no variants)',
  );
  await expect(
    checkLocation(malformed, { variant: "high", outputFormat: "text" }),
  ).rejects.toThrow(
    'Reviewer variant "high" is unavailable (model has no variants)',
  );
  expect(
    await checkLocation(malformed, {
      variant: MODEL_DEFAULT_VARIANT,
      outputFormat: "text",
    }),
  ).toEqual({ variant: undefined });
  const missingCapabilities = {
    data: [
      {
        providerID: "fixture",
        id: "reviewer",
        variants: [{ id: "max" }],
      },
    ],
  };
  await expect(checkLocation(missingCapabilities)).rejects.toThrow(
    "Reviewer model does not support structured tool output",
  );
  const malformedEntries = {
    data: [
      {
        providerID: "fixture",
        id: "reviewer",
        capabilities: { tools: true },
        variants: [null, { id: 5 }, { id: "high" }],
      },
    ],
  };
  expect(await checkLocation(malformedEntries, { variant: "high" })).toEqual({
    variant: "high",
  });
  const nonBooleanTools = {
    data: [
      {
        providerID: "fixture",
        id: "reviewer",
        capabilities: { tools: "yes" },
        variants: [{ id: "high" }],
      },
    ],
  };
  await expect(
    checkLocation(nonBooleanTools, { variant: "high" }),
  ).rejects.toThrow("Reviewer model does not support structured tool output");
});

test("findCatalogModel and catalogModelFacts keep unread host fields unknown", () => {
  const listed: ListedModel = { providerID: "fixture", id: "reviewer" };
  const found = findCatalogModel({ data: [listed] }, "fixture", "reviewer");
  expect(found?.listed).toBe(true);
  if (found === undefined || !found.listed)
    throw new Error("model should be listed");
  expect(catalogModelFacts(found.model)).toEqual({
    listed: true,
    addedChars: 1500,
  });
  const withVariants = findCatalogModel(
    {
      data: [
        {
          providerID: "fixture",
          id: "reviewer",
          capabilities: "broken",
          variants: [null, { id: 3 }, { id: "high" }],
          limit: "broken",
        },
      ],
    },
    "fixture",
    "reviewer",
  );
  if (withVariants === undefined || !withVariants.listed)
    throw new Error("model should be listed");
  expect(catalogModelFacts(withVariants.model)).toEqual({
    listed: true,
    addedChars: 1500,
    variants: ["high"],
  });
});
