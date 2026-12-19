import { afterEach, describe, expect, test } from "bun:test";
import { genericSystemOneProvider } from "../../src/modules/config/models/system-one-providers.ts";
import { resolveConfig } from "../../src/modules/config/services/config.ts";
import {
  isSystemOneReviewerModel,
  isValidEscalationReviewer,
  systemOneProviderFor,
} from "../../src/modules/config/services/reviewer-model.ts";
import { resolveSystemOneRouting } from "../../src/modules/config/services/system-one-routing.ts";
import type {
  ProviderCredentialResolver,
  ReviewOptions,
} from "../../src/modules/reviewer/ports.ts";
import { parseSystemOneReview } from "../../src/modules/reviewer/services/review.ts";
import {
  genericEndpoint,
  resolveConfigReference,
} from "../../src/modules/reviewer/services/system-one-endpoint.ts";
import { loadLayers } from "../config-layer-fixtures.ts";
import {
  LIQUID_KEY,
  SK_CREDENTIAL,
  SK_CREDENTIAL_LONG,
} from "../fixtures/synthetic-secrets.ts";
import { response } from "./system-one-fixtures.ts";

const generic = { providerID: "omniroute", modelIDs: ["decision-1"] };

describe("generic System One provider matching", () => {
  test("a model on the generic provider is System One when modelIDs lists it", () => {
    expect(isSystemOneReviewerModel("omniroute/decision-1", generic)).toBe(
      true,
    );
    expect(isSystemOneReviewerModel("omniroute/decision-1")).toBe(false);
  });

  test("with modelIDs set, another model on the same provider is not System One and works as escalationReviewer", () => {
    const config = resolveConfig({
      model: "omniroute/decision-1",
      systemOneProvider: generic,
      escalationReviewer: { model: "omniroute/chat-big" },
    });
    expect(
      isSystemOneReviewerModel("omniroute/chat-big", config.systemOneProvider),
    ).toBe(false);
    expect(config.escalationReviewer?.model).toBe("omniroute/chat-big");
  });

  test("the primary System One model on a modelIDs-scoped provider is refused as escalationReviewer", () => {
    const config = resolveConfig({
      model: "omniroute/decision-1",
      systemOneProvider: generic,
      escalationReviewer: { model: "omniroute/decision-1" },
    });
    expect(config.escalationReviewer).toBeUndefined();
    expect(
      isValidEscalationReviewer({ model: "omniroute/decision-1" }, generic),
    ).toBe(false);
    expect(
      isValidEscalationReviewer({ model: "omniroute/chat-big" }, generic),
    ).toBe(true);
  });

  test("without modelIDs every model on the provider is System One, so none can be escalationReviewer", () => {
    const config = resolveConfig({
      model: "omniroute/a",
      systemOneProvider: { providerID: "omniroute" },
      escalationReviewer: { model: "omniroute/b" },
    });
    expect(config.escalationReviewer).toBeUndefined();
  });

  test("the fixed table keeps priority for its own providers", () => {
    const g = { providerID: "opencode" };
    expect(
      systemOneProviderFor("opencode/jev-1.13", g)?.provider.generic,
    ).toBeUndefined();
    expect(systemOneProviderFor("opencode/other", g)?.provider.generic).toBe(
      true,
    );
  });

  test("a malformed model string matches no provider", () => {
    expect(
      systemOneProviderFor("omniroute", { providerID: "omniroute" }),
    ).toBeUndefined();
    expect(
      systemOneProviderFor("omniroute/", { providerID: "omniroute" }),
    ).toBeUndefined();
  });

  test("the generic echo check: same id or a dated id passes, another model fails", () => {
    const p = genericSystemOneProvider({ providerID: "o", modelIDs: ["m"] });
    expect(p.acceptsResponse("m", "m")).toBe(true);
    expect(p.acceptsResponse("m", "m-20261201")).toBe(true);
    expect(p.acceptsResponse("m", "m2")).toBe(false);
    expect(p.acceptsResponse("m", "other-20261201")).toBe(false);
  });

  test("the generic provider carries the configured key name and base URL", () => {
    const p = genericSystemOneProvider({
      providerID: "o",
      baseURL: "https://gateway.example.com",
      apiKeyEnv: "SYNTHETIC_GATEWAY_KEY",
    });
    expect(p.generic).toBe(true);
    expect(p.keyEnv).toBe("SYNTHETIC_GATEWAY_KEY");
    expect(p.baseURL).toBe("https://gateway.example.com");
    expect(p.accepts("anything")).toBe(true);
    const bare = genericSystemOneProvider({ providerID: "o" });
    expect(bare.keyEnv).toBeUndefined();
    expect(bare.baseURL).toBeUndefined();
  });

  test("an invalid systemOneProvider resolves to none", () => {
    for (const value of [
      "omniroute",
      { providerID: "omni/route" },
      { providerID: "omniroute", modelIDs: [] },
      { providerID: "omniroute", extra: true },
    ]) {
      const config = resolveConfig({
        model: "omniroute/decision-1",
        systemOneProvider: value,
      });
      expect(config.systemOneProvider).toBeUndefined();
      expect(
        isSystemOneReviewerModel(config.model, config.systemOneProvider),
      ).toBe(false);
    }
  });

  test("the resolved provider follows systemOneDenialReview in key order", () => {
    const keys = Object.keys(
      resolveConfig({
        model: "omniroute/decision-1",
        systemOneProvider: generic,
      }),
    );
    expect(keys.indexOf("systemOneProvider")).toBe(
      keys.indexOf("systemOneDenialReview") + 1,
    );
  });

  test("a generic System One model's response is checked against the generic echo rule", () => {
    const config = resolveConfig({
      model: "omniroute/decision-1",
      systemOneProvider: generic,
    });
    const echoed = (model: string): unknown => ({ ...response(), model });
    expect(
      parseSystemOneReview(echoed("decision-1-20261201"), config),
    ).toBeDefined();
    expect(parseSystemOneReview(echoed("other-model"), config)).toBeUndefined();
  });
});

describe("generic System One provider routing and warnings", () => {
  test("routing is active for a generic System One model with an escalation reviewer", () => {
    const config = resolveConfig({
      model: "omniroute/decision-1",
      systemOneProvider: generic,
      escalationReviewer: { model: "omniroute/chat-big" },
      systemOneEscalation: "reasoning-first",
    });
    expect(resolveSystemOneRouting(config).reasoningFirst).toBe(true);
    expect(config.configWarnings).toBeUndefined();
  });

  test("a provider the reviewer model is not on gets an inactive warning", () => {
    const config = resolveConfig({ systemOneProvider: generic });
    expect(config.configWarnings).toEqual([
      'systemOneProvider is inactive: config.model "openai/gpt-6-luna" is not a System One model on provider "omniroute"',
    ]);
  });

  test("a model on the provider that modelIDs leaves out gets the inactive warning", () => {
    const config = resolveConfig({
      model: "omniroute/chat-big",
      systemOneProvider: generic,
    });
    expect(config.configWarnings).toEqual([
      'systemOneProvider is inactive: config.model "omniroute/chat-big" is not a System One model on provider "omniroute"',
    ]);
  });

  test("a model the fixed table claims gets the built-in-priority warning", () => {
    const config = resolveConfig({
      model: "opencode/jev-1",
      systemOneProvider: { providerID: "opencode", modelIDs: ["other"] },
    });
    expect(config.configWarnings).toEqual([
      'systemOneProvider is inactive: config.model "opencode/jev-1" is served by a built-in System One provider, which takes priority',
    ]);
  });

  test("a built-in model on another provider gets the plain inactive warning", () => {
    const config = resolveConfig({
      model: "opencode/jev-1",
      systemOneProvider: generic,
    });
    expect(config.configWarnings).toEqual([
      'systemOneProvider is inactive: config.model "opencode/jev-1" is not a System One model on provider "omniroute"',
    ]);
  });

  test("the provider's own warnings go into configWarnings", () => {
    const config = resolveConfig({
      model: "omniroute/decision-1",
      systemOneProvider: { providerID: "omniroute" },
    });
    expect(config.configWarnings).toEqual([
      'systemOneProvider has no modelIDs: every model on provider "omniroute" is treated as a System One decision model',
    ]);
  });
});

describe("a key pasted as apiKeyEnv", () => {
  test("degrades the config and is never repeated in the config, warnings or degraded entries", () => {
    const { config, warnings } = loadLayers({
      global: {
        model: "omniroute/decision-1",
        systemOneProvider: { providerID: "omniroute", apiKeyEnv: LIQUID_KEY },
      },
    });
    expect(config.systemOneProvider).toBeUndefined();
    expect(config.configDegraded).toEqual([
      "global config systemOneProvider is invalid and was ignored: systemOneProvider.apiKeyEnv looks like an API key, not the name of an environment variable",
    ]);
    expect(JSON.stringify(config)).not.toContain(LIQUID_KEY);
    expect(warnings.join("\n")).not.toContain(LIQUID_KEY);
  });
});

describe("trusted degradation judges escalationReviewer against the trusted provider", () => {
  test("a global provider makes a trusted inline reviewer on a listed model invalid", () => {
    const { config } = loadLayers({
      global: { systemOneProvider: generic },
      inline: {
        model: "omniroute/decision-1",
        escalationReviewer: { model: "omniroute/decision-1" },
      },
    });
    expect(config.configDegraded).toEqual([
      'inline config escalationReviewer is a System One model on systemOneProvider "omniroute" and was ignored',
    ]);
  });

  test("a trusted inline provider makes a global reviewer on a listed model invalid", () => {
    const { config, warnings } = loadLayers({
      global: { escalationReviewer: { model: "omniroute/decision-1" } },
      inline: { model: "omniroute/decision-1", systemOneProvider: generic },
      printConfigWarnings: false,
    });
    expect(config.configDegraded).toEqual([
      'global config escalationReviewer is a System One model on systemOneProvider "omniroute" and was ignored',
    ]);
    expect(warnings).toEqual([
      'permission-reviewer: global config escalationReviewer is a System One model on systemOneProvider "omniroute" and was ignored; automatic approval stays disabled until it is fixed',
    ]);
  });

  test("a reviewer on a model the provider leaves out does not degrade", () => {
    const { config } = loadLayers({
      global: { systemOneProvider: generic },
      inline: {
        model: "omniroute/decision-1",
        escalationReviewer: { model: "omniroute/chat-big" },
      },
    });
    expect(config.configDegraded).toBeUndefined();
    expect(config.escalationReviewer?.model).toBe("omniroute/chat-big");
  });
});

describe("generic System One endpoint and key choice", () => {
  const label = "omniroute/decision-1";
  const KEY = SK_CREDENTIAL;
  const HOST_KEY = SK_CREDENTIAL_LONG;
  const VAR = "SYNTHETIC_P6_ENDPOINT_KEY";
  const saved = process.env[VAR];
  afterEach(() => {
    if (saved === undefined) delete process.env[VAR];
    else process.env[VAR] = saved;
  });
  const messageOf = (run: () => unknown): string => {
    try {
      run();
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return "";
  };

  test("explicit apiKeyEnv and baseURL need no host lookup", () => {
    process.env[VAR] = ` ${KEY} `;
    expect(
      genericEndpoint({
        generic: {
          providerID: "o",
          apiKeyEnv: VAR,
          baseURL: "https://gw.example.com",
        },
        label,
      }),
    ).toEqual({ baseURL: "https://gw.example.com", apiKey: KEY });
  });

  test("host baseURL http://10.0.0.5 is refused without allowInsecureHTTP", () => {
    expect(() =>
      genericEndpoint({
        generic: { providerID: "o" },
        host: { apiKey: HOST_KEY, baseURL: "http://10.0.0.5/v1" },
        label,
      }),
    ).toThrow(/Invalid base URL for omniroute\/decision-1/);
  });

  test("host baseURL http://10.0.0.5 is accepted with allowInsecureHTTP", () => {
    expect(
      genericEndpoint({
        generic: { providerID: "o", allowInsecureHTTP: true },
        host: { apiKey: HOST_KEY, baseURL: "http://10.0.0.5/v1" },
        label,
      }),
    ).toEqual({ baseURL: "http://10.0.0.5", apiKey: HOST_KEY });
  });

  test("{env:NAME} resolves from the environment; {file:x} and mixed text do not", () => {
    process.env[VAR] = ` ${KEY} `;
    expect(resolveConfigReference(` {env:${VAR}} `)).toBe(KEY);
    expect(resolveConfigReference("{file:/tmp/k}")).toBeUndefined();
    expect(resolveConfigReference(`pre-{env:${VAR}}`)).toBeUndefined();
    expect(resolveConfigReference(`{env:${VAR}}-post`)).toBeUndefined();
    expect(resolveConfigReference("  plain  ")).toBe("plain");
    expect(resolveConfigReference(undefined)).toBeUndefined();
    delete process.env[VAR];
    expect(resolveConfigReference(`{env:${VAR}}`)).toBeUndefined();
    process.env[VAR] = "  ";
    expect(resolveConfigReference(`{env:${VAR}}`)).toBeUndefined();
  });

  test("a host {env:NAME} key and baseURL resolve through the environment", () => {
    process.env[VAR] = KEY;
    expect(
      genericEndpoint({
        generic: { providerID: "o" },
        host: { apiKey: `{env:${VAR}}`, baseURL: "https://gw.example.com/v1" },
        label,
      }),
    ).toEqual({ baseURL: "https://gw.example.com", apiKey: KEY });
  });

  test("error text names the setting and never the key", () => {
    process.env[VAR] = KEY;
    const missingURL = messageOf(() =>
      genericEndpoint({
        generic: { providerID: "o", apiKeyEnv: VAR },
        host: { apiKey: HOST_KEY },
        label,
      }),
    );
    expect(missingURL).toMatch(/Missing base URL for omniroute\/decision-1/);
    expect(missingURL).toContain("systemOneProvider.baseURL");
    const badURL = messageOf(() =>
      genericEndpoint({
        generic: { providerID: "o", apiKeyEnv: VAR },
        host: { baseURL: "http://10.0.0.5" },
        label,
      }),
    );
    expect(badURL).toContain("systemOneProvider.allowInsecureHTTP");
    delete process.env[VAR];
    const noKey = messageOf(() =>
      genericEndpoint({
        generic: {
          providerID: "o",
          apiKeyEnv: VAR,
          baseURL: "https://gw.example.com",
        },
        label,
      }),
    );
    expect(noKey).toMatch(/Missing credentials for omniroute\/decision-1/);
    expect(noKey).toContain("systemOneProvider.apiKeyEnv");
    expect(noKey).toContain(VAR);
    const noKeyUnset = messageOf(() =>
      genericEndpoint({
        generic: { providerID: "o", baseURL: "https://gw.example.com" },
        label,
      }),
    );
    expect(noKeyUnset).toContain("systemOneProvider.apiKeyEnv");
    for (const text of [missingURL, badURL, noKey, noKeyUnset]) {
      expect(text).not.toContain(KEY);
      expect(text).not.toContain(HOST_KEY);
    }
  });

  test("an apiKeyEnv value wins over the host key", () => {
    process.env[VAR] = KEY;
    expect(
      genericEndpoint({
        generic: {
          providerID: "o",
          apiKeyEnv: VAR,
          baseURL: "https://gw.example.com",
        },
        host: { apiKey: HOST_KEY },
        label,
      }).apiKey,
    ).toBe(KEY);
  });

  test("an apiKeyEnv that is set but empty or missing fails with Missing credentials and does not use the host key", () => {
    const run = (): string =>
      messageOf(() =>
        genericEndpoint({
          generic: {
            providerID: "o",
            apiKeyEnv: VAR,
            baseURL: "https://gw.example.com",
          },
          host: { apiKey: HOST_KEY },
          label,
        }),
      );
    delete process.env[VAR];
    expect(run()).toMatch(/Missing credentials/);
    process.env[VAR] = "   ";
    const empty = run();
    expect(empty).toMatch(/Missing credentials/);
    expect(empty).not.toContain(HOST_KEY);
  });

  test("the host key is used only when apiKeyEnv is unset", () => {
    expect(
      genericEndpoint({
        generic: { providerID: "o", baseURL: "https://gw.example.com" },
        host: { apiKey: ` ${HOST_KEY} ` },
        label,
      }).apiKey,
    ).toBe(HOST_KEY);
  });

  test("a credential resolver's result feeds the endpoint choice as the host lookup", async () => {
    const resolveCredentials: ProviderCredentialResolver = async () => ({
      apiKey: HOST_KEY,
      baseURL: "https://gw.example.com/v1",
    });
    const options: ReviewOptions = { resolveCredentials };
    const host = await options.resolveCredentials?.(
      "omniroute",
      new AbortController().signal,
    );
    expect(
      genericEndpoint({
        generic: { providerID: "omniroute" },
        label,
        ...(host === undefined ? {} : { host }),
      }),
    ).toEqual({ baseURL: "https://gw.example.com", apiKey: HOST_KEY });
  });
});
