import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { SYSTEM_ONE_PROVIDERS } from "../../../src/modules/config/models/system-one-providers.ts";
import { validateModel } from "../lib/model-validation.mjs";
import { replayConfig } from "../lib/replay-config.mjs";
import {
  resolveSystemOneModel,
  systemOneKeyShape,
} from "../lib/system-one-provider.mjs";
import { adapter, core } from "./plugin-fixtures.mjs";

const { DEFAULT_CONFIG } = await core("src/modules/config/services/config.ts");

const stub = {
  openrouter: {
    keyEnv: "OPENROUTER_API_KEY",
    baseURL: "https://openrouter.ai/api",
    keyShape: { pattern: /^sk-or-/, message: "not an OpenRouter key" },
    accepts: (id) => id.startsWith("cloudflare/") || id.includes("jev"),
    incompatibleReason: (id) =>
      id.startsWith("respan/") ? "rejects the request" : undefined,
  },
  "typesafe-ai": {
    keyEnv: "TYPESAFE_API_KEY",
    accepts: (id) => id.startsWith("jev"),
  },
  "liquid-ai": {
    keyEnv: "LIQUID_API_KEY",
    baseURL: "https://api.liquid.ai/decisions",
    accepts: (id) => id === "d1",
  },
};
const clef = {
  id: "clef",
  provider: "openrouter",
  model: "cloudflare/clef",
  transport: "system-one",
  format: "system_one",
};

test("resolves an OpenRouter profile", () => {
  const resolved = resolveSystemOneModel(clef, stub);
  assert.equal(resolved.endpoint, "https://openrouter.ai/api");
  assert.equal(resolved.apiKeyEnv, "OPENROUTER_API_KEY");
  assert.equal(resolved.provider, "openrouter");
  assert.deepEqual(JSON.parse(JSON.stringify(resolved)), resolved);
});

test("resolves against the plugin's real provider table", () => {
  const resolved = resolveSystemOneModel(clef, SYSTEM_ONE_PROVIDERS);
  assert.equal(resolved.endpoint, "https://openrouter.ai/api");
  assert.equal(resolved.apiKeyEnv, "OPENROUTER_API_KEY");
  assert.equal(
    resolveSystemOneModel(
      { ...clef, model: "typesafe/jev-1.14:nitro" },
      SYSTEM_ONE_PROVIDERS,
    ).model,
    "typesafe/jev-1.14:nitro",
  );
  assert.throws(
    () =>
      resolveSystemOneModel(
        { ...clef, provider: "liquid-ai", model: "lfm-2.5" },
        SYSTEM_ONE_PROVIDERS,
      ),
    /not a System One model the plugin accepts/,
  );
  assert.throws(
    () =>
      resolveSystemOneModel(
        { ...clef, model: "respan/span-01" },
        SYSTEM_ONE_PROVIDERS,
      ),
    /incompatible/,
  );
  assert.deepEqual(
    systemOneKeyShape(clef, SYSTEM_ONE_PROVIDERS)?.pattern,
    SYSTEM_ONE_PROVIDERS.openrouter.keyShape.pattern,
  );
});

test("accepts a routing suffix", () => {
  const resolved = resolveSystemOneModel(
    { ...clef, model: "typesafe/jev-1.14:nitro" },
    stub,
  );
  assert.equal(resolved.model, "typesafe/jev-1.14:nitro");
});

test("refuses an unknown provider, including inherited property names", () => {
  for (const provider of ["nowhere", "constructor", "__proto__"])
    assert.throws(
      () => resolveSystemOneModel({ ...clef, provider }, stub),
      { message: `clef: unknown System One provider ${provider}` },
      provider,
    );
});

test("refuses a model the plugin refuses", () => {
  assert.throws(
    () =>
      resolveSystemOneModel(
        { ...clef, provider: "liquid-ai", model: "d9" },
        stub,
      ),
    {
      message:
        "clef: liquid-ai/d9 is not a System One model the plugin accepts",
    },
  );
});

test("refuses an incompatible model", () => {
  assert.throws(
    () =>
      resolveSystemOneModel(
        { ...clef, model: "respan/span-01" },
        {
          ...stub,
          openrouter: { ...stub.openrouter, accepts: () => true },
        },
      ),
    {
      message:
        "clef: openrouter/respan/span-01 is incompatible: rejects the request",
    },
  );
  assert.throws(
    () =>
      resolveSystemOneModel(
        { ...clef, model: "respan/span-01" },
        SYSTEM_ONE_PROVIDERS,
      ),
    /incompatible/,
  );
});

test("refuses a foreign endpoint and tolerates a trailing slash on the provider's own", () => {
  assert.throws(
    () =>
      resolveSystemOneModel(
        { ...clef, endpoint: "https://evil.invalid/api" },
        stub,
      ),
    {
      message:
        "clef: endpoint must be https://openrouter.ai/api for System One provider openrouter",
    },
  );
  assert.equal(
    resolveSystemOneModel(
      { ...clef, endpoint: "https://openrouter.ai/api/" },
      stub,
    ).provider,
    "openrouter",
  );
});

test("an SDK-default provider gets the SDK's endpoint", () => {
  const resolved = resolveSystemOneModel(
    { ...clef, provider: "typesafe-ai", model: "jev-1.14" },
    stub,
  );
  assert.equal(resolved.endpoint, "https://api.typesafe.ai");
  assert.equal(resolved.apiKeyEnv, "TYPESAFE_API_KEY");
});

test("refuses a foreign typesafe endpoint", () => {
  const typesafe = { ...clef, provider: "typesafe-ai", model: "jev-1.14" };
  assert.throws(
    () =>
      resolveSystemOneModel(
        { ...typesafe, endpoint: "https://evil.invalid" },
        stub,
      ),
    {
      message:
        "clef: endpoint must be https://api.typesafe.ai for System One provider typesafe-ai",
    },
  );
  assert.equal(
    resolveSystemOneModel(
      { ...typesafe, endpoint: "https://api.typesafe.ai/" },
      stub,
    ).provider,
    "typesafe-ai",
  );
});

test("an explicit apiKeyEnv must be the provider's own", () => {
  assert.equal(
    resolveSystemOneModel({ ...clef, apiKeyEnv: "OPENROUTER_API_KEY" }, stub)
      .apiKeyEnv,
    "OPENROUTER_API_KEY",
  );
  assert.throws(
    () => resolveSystemOneModel({ ...clef, apiKeyEnv: "MY_KEY" }, stub),
    {
      message:
        "clef: apiKeyEnv must be OPENROUTER_API_KEY for System One provider openrouter",
    },
  );
});

test("key shape comes from the provider and never rides on the model", () => {
  const shape = systemOneKeyShape(clef, stub);
  assert.equal(shape.message, "not an OpenRouter key");
  assert(shape.pattern.test("sk-or-x"));
  assert.equal(
    systemOneKeyShape({ ...clef, provider: "liquid-ai" }, stub),
    undefined,
  );
  assert.equal(
    systemOneKeyShape({ id: "legacy", model: "jev-1" }, stub),
    undefined,
  );
  assert(!("keyShape" in resolveSystemOneModel(clef, stub)));
});

test("legacy profile", async () => {
  const { models } = JSON.parse(
    await readFile(
      new URL("../examples/models.system-one.example.json", import.meta.url),
      "utf8",
    ),
  );
  const legacy = validateModel(models[0]);
  assert.strictEqual(resolveSystemOneModel(legacy, stub), legacy);
  assert.equal(
    replayConfig(DEFAULT_CONFIG, {}, legacy).model,
    "opencode/jev-1.13-free",
  );
});

test("replay config uses provider", () => {
  const resolved = resolveSystemOneModel(clef, stub);
  assert.equal(
    replayConfig(DEFAULT_CONFIG, {}, resolved).model,
    "openrouter/cloudflare/clef",
  );
});

test("the replay adapter exposes the plugin's provider table", () => {
  assert.strictEqual(adapter.systemOneProviders, SYSTEM_ONE_PROVIDERS);
});
