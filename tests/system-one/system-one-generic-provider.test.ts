import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ReviewExecutionResult } from "../../src/kernel/review-result.ts";
import type { ReviewerConfig } from "../../src/kernel/reviewer-config.ts";
import { genericSystemOneProvider } from "../../src/modules/config/models/system-one-providers.ts";
import { resolveConfig } from "../../src/modules/config/services/config.ts";
import {
  isSystemOneReviewerModel,
  isValidEscalationReviewer,
  systemOneProviderFor,
} from "../../src/modules/config/services/reviewer-model.ts";
import { resolveSystemOneRouting } from "../../src/modules/config/services/system-one-routing.ts";
import { ReviewAttempt } from "../../src/modules/review/services/review-attempt.ts";
import type {
  ProviderCredentialResolver,
  ProviderCredentials,
  ReviewOptions,
} from "../../src/modules/reviewer/ports.ts";
import { SystemOneReviewerBackend } from "../../src/modules/reviewer/services/backend.ts";
import { parseSystemOneReview } from "../../src/modules/reviewer/services/review.ts";
import {
  type Fetch,
  genericEndpoint,
  resolveConfigReference,
} from "../../src/modules/reviewer/services/system-one-endpoint.ts";
import { createSystemOneInvoker } from "../../src/modules/reviewer/services/system-one-invoker.ts";
import { loadLayers } from "../config-layer-fixtures.ts";
import {
  LIQUID_KEY,
  SK_CREDENTIAL,
  SK_CREDENTIAL_LONG,
} from "../fixtures/synthetic-secrets.ts";
import {
  envelope,
  response,
  reviewOnce,
  systemOneResponse,
} from "./system-one-fixtures.ts";

const generic = { providerID: "omniroute", modelIDs: ["decision-1"] };
const state = {
  trustedPolicy: { reviewer: "policy", tenant: "tenant" },
  untrustedEvidence: "evidence",
};
const signal: AbortSignal = new AbortController().signal;
type Call = { url: string; authorization: string | null };
const recorder = (
  model = "decision-1-20261201",
): {
  calls: Call[];
  fetchImpl: Fetch;
} => {
  const calls: Call[] = [];
  return {
    calls,
    fetchImpl: async (
      url: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      calls.push({
        url: String(url),
        authorization: new Headers(init?.headers).get("authorization"),
      });
      return systemOneResponse(model);
    },
  };
};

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

  test("a provider the reviewer model is not on gets a warning that it does not review", () => {
    const config = resolveConfig({ systemOneProvider: generic });
    expect(config.configWarnings).toEqual([
      'systemOneProvider does not review: model is "session"; a session on one of its modelIDs cannot be reviewed. Remove systemOneProvider or set model to one of its models',
    ]);
  });

  test("a provider without modelIDs names it, since every model there counts", () => {
    const config = resolveConfig({
      systemOneProvider: { providerID: "omniroute" },
    });
    expect(config.configWarnings).toEqual([
      'systemOneProvider has no modelIDs: every model on provider "omniroute" is treated as a System One decision model',
      'systemOneProvider does not review: model is "session"; a session on provider "omniroute" cannot be reviewed. Remove systemOneProvider or set model to one of its models',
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
      'systemOneProvider is inactive: config.model "opencode/jev-1" is served by a built-in System One provider, which takes priority; its baseURL and apiKeyEnv are not used',
    ]);
  });

  describe("a systemOneProvider for OpenCode Go", () => {
    const VAR = "SYNTHETIC_GO_KEY";
    const saved = {
      opencode: process.env.OPENCODE_API_KEY,
      own: process.env[VAR],
    };
    beforeEach(() => {
      delete process.env.OPENCODE_API_KEY;
      delete process.env[VAR];
    });
    afterEach(() => {
      if (saved.opencode === undefined) delete process.env.OPENCODE_API_KEY;
      else process.env.OPENCODE_API_KEY = saved.opencode;
      if (saved.own === undefined) delete process.env[VAR];
      else process.env[VAR] = saved.own;
    });
    const provider = {
      providerID: "opencode-go",
      modelIDs: ["jev-1.16", "other"],
      baseURL: "https://opencode.ai/inference/go/systemone",
      apiKeyEnv: VAR,
    };
    const goConfig = (
      systemOneProvider: Record<string, unknown>,
    ): ReviewerConfig => {
      const config = resolveConfig({
        model: "opencode-go/jev-1.16",
        systemOneProvider,
      });
      expect(config.configWarnings).toEqual([
        'systemOneProvider is inactive: config.model "opencode-go/jev-1.16" is served by a built-in System One provider, which takes priority; its baseURL and apiKeyEnv are not used',
      ]);
      return config;
    };

    test("the built-in OpenCode Go route replaces a systemOneProvider for its decision models", () => {
      const { calls, fetchImpl } = recorder("jev-1.16");
      let resolved = 0;
      const resolveCredentials = async (): Promise<ProviderCredentials> => {
        resolved += 1;
        return { apiKey: "synthetic-host-key" };
      };
      const { apiKeyEnv: _, ...hostKeyed } = provider;

      for (const [systemOneProvider, resolver] of [
        [provider, undefined],
        [hostKeyed, resolveCredentials],
      ] as const) {
        const config = goConfig(systemOneProvider);
        expect(() =>
          createSystemOneInvoker(config, fetchImpl, resolver),
        ).toThrow(
          "Missing OPENCODE_API_KEY for System One reviewer opencode-go/jev-1.16",
        );
      }
      expect(calls).toHaveLength(0);
      expect(resolved).toBe(0);
      expect(
        systemOneProviderFor("opencode-go/other", provider)?.provider.generic,
      ).toBe(true);
    });

    test("with both keys set, the built-in OpenCode Go route uses its own endpoint and key", async () => {
      process.env.OPENCODE_API_KEY = "synthetic-opencode-key";
      process.env[VAR] = "synthetic-go-proxy-key";
      const { calls, fetchImpl } = recorder("jev-1.16");
      const config = goConfig({
        ...provider,
        modelIDs: ["jev-1.16"],
        baseURL: "https://proxy.example.com/go",
      });
      await createSystemOneInvoker(config, fetchImpl)(state, signal);
      expect(calls).toEqual([
        {
          url: "https://opencode.ai/inference/go/systemone/v1/systemone",
          authorization: "Bearer synthetic-opencode-key",
        },
      ]);
    });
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
      'permission-reviewer: global config escalationReviewer is a System One model on systemOneProvider "omniroute" and was ignored; automatic approval stays disabled until it is fixed; restart OpenCode if approval stays off after the fix',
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
    expect(missingURL).not.toContain("OpenCode config");
    const afterLookup = messageOf(() =>
      genericEndpoint({
        generic: { providerID: "o", apiKeyEnv: VAR },
        label,
        hostLookup: true,
      }),
    );
    expect(afterLookup).toContain("global OpenCode config");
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

  test.each([
    ["OMNIROUTE_API_KEY", "OMNIROUTE_API_KEY"],
    ["awk_1f9c2b7d4ft8", "awk_…"],
    ["short_pasted", "name not shown"],
  ])("a missing apiKeyEnv %s is shown as %s", (apiKeyEnv, shown) => {
    delete process.env[apiKeyEnv];
    const message = messageOf(() =>
      genericEndpoint({
        generic: {
          providerID: "o",
          apiKeyEnv,
          baseURL: "https://gw.example.com",
        },
        label,
      }),
    );
    expect(message).toContain(`systemOneProvider.apiKeyEnv (${shown}) is`);
    if (shown !== apiKeyEnv) expect(message).not.toContain(apiKeyEnv);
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
});

describe("generic System One requests through the backend and the host lookup", () => {
  const HOST_KEY = SK_CREDENTIAL_LONG;
  const OTHER_KEY = SK_CREDENTIAL;
  const VAR = "SYNTHETIC_P6_GATEWAY_KEY";
  const saved = { key: process.env[VAR], fetch: globalThis.fetch };
  afterEach(() => {
    globalThis.fetch = saved.fetch;
    if (saved.key === undefined) delete process.env[VAR];
    else process.env[VAR] = saved.key;
  });
  const resolverSpy = (
    credentials: ProviderCredentials | undefined,
  ): {
    resolve: ProviderCredentialResolver;
    calls: Array<{ providerID: string; signal: AbortSignal }>;
  } => {
    const calls: Array<{ providerID: string; signal: AbortSignal }> = [];
    return {
      calls,
      resolve: async (
        providerID: string,
        lookupSignal: AbortSignal,
      ): Promise<ProviderCredentials | undefined> => {
        calls.push({ providerID, signal: lookupSignal });
        return credentials;
      },
    };
  };
  const hostOnly = (): ReviewerConfig =>
    resolveConfig({
      model: "omniroute/decision-1",
      systemOneProvider: generic,
    });

  test("review's options.resolveCredentials reaches the invoker and wins over the constructor's", async () => {
    const { calls, fetchImpl } = recorder();
    globalThis.fetch = fetchImpl as unknown as typeof fetch;
    const fromConstructor = resolverSpy({
      apiKey: OTHER_KEY,
      baseURL: "https://constructor.example.com",
    });
    const fromOptions = resolverSpy({
      apiKey: HOST_KEY,
      baseURL: "https://options.example.com/v1",
    });
    const backend = new SystemOneReviewerBackend(
      hostOnly(),
      undefined,
      undefined,
      undefined,
      undefined,
      fromConstructor.resolve,
    );
    const options: ReviewOptions = { resolveCredentials: fromOptions.resolve };
    const attempt = new ReviewAttempt("generation", 60_000);
    let result: ReviewExecutionResult;
    try {
      result = await backend.review(
        envelope(),
        attempt,
        undefined,
        undefined,
        options,
      );
    } finally {
      attempt.close("finished");
    }
    expect(result.decisionSource).toBe("system-one-reviewer");
    expect(fromOptions.calls.map((c) => c.providerID)).toEqual(["omniroute"]);
    expect(fromConstructor.calls).toHaveLength(0);
    expect(calls).toEqual([
      {
        url: "https://options.example.com/v1/systemone",
        authorization: `Bearer ${HOST_KEY}`,
      },
    ]);

    calls.length = 0;
    expect((await reviewOnce(backend)).decisionSource).toBe(
      "system-one-reviewer",
    );
    expect(fromConstructor.calls).toHaveLength(1);
    expect(calls).toEqual([
      {
        url: "https://constructor.example.com/v1/systemone",
        authorization: `Bearer ${OTHER_KEY}`,
      },
    ]);
  });

  test("a dated response model is accepted and a different model is not (parseSystemOneReview)", async () => {
    const config = hostOnly();
    expect(
      parseSystemOneReview(
        await systemOneResponse("decision-1-20261201").json(),
        config,
      ),
    ).toBeDefined();
    expect(
      parseSystemOneReview(
        await systemOneResponse("other-model").json(),
        config,
      ),
    ).toBeUndefined();
  });

  test("the host lookup supplies key and base URL when the file sets neither, and is not called when both are set", async () => {
    const host = resolverSpy({
      apiKey: HOST_KEY,
      baseURL: "https://host.example.com/v1",
    });
    const neither = recorder();
    await createSystemOneInvoker(
      hostOnly(),
      neither.fetchImpl,
      host.resolve,
    )(state, signal);
    expect(host.calls.map((c) => c.providerID)).toEqual(["omniroute"]);
    expect(host.calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(neither.calls).toEqual([
      {
        url: "https://host.example.com/v1/systemone",
        authorization: `Bearer ${HOST_KEY}`,
      },
    ]);

    process.env[VAR] = OTHER_KEY;
    const both = recorder();
    const unused = resolverSpy({ apiKey: HOST_KEY });
    await createSystemOneInvoker(
      resolveConfig({
        model: "omniroute/decision-1",
        systemOneProvider: {
          ...generic,
          apiKeyEnv: VAR,
          baseURL: "https://gw.example.com",
        },
      }),
      both.fetchImpl,
      unused.resolve,
    )(state, signal);
    expect(unused.calls).toHaveLength(0);
    expect(both.calls).toEqual([
      {
        url: "https://gw.example.com/v1/systemone",
        authorization: `Bearer ${OTHER_KEY}`,
      },
    ]);
  });

  test("with only one of baseURL and apiKeyEnv set, the host lookup runs and the file's value wins", async () => {
    process.env[VAR] = OTHER_KEY;
    const host = resolverSpy({
      apiKey: HOST_KEY,
      baseURL: "https://host.example.com",
    });
    const keyOnly = recorder();
    await createSystemOneInvoker(
      resolveConfig({
        model: "omniroute/decision-1",
        systemOneProvider: { ...generic, apiKeyEnv: VAR },
      }),
      keyOnly.fetchImpl,
      host.resolve,
    )(state, signal);
    expect(keyOnly.calls).toEqual([
      {
        url: "https://host.example.com/v1/systemone",
        authorization: `Bearer ${OTHER_KEY}`,
      },
    ]);
    const urlOnly = recorder();
    await createSystemOneInvoker(
      resolveConfig({
        model: "omniroute/decision-1",
        systemOneProvider: { ...generic, baseURL: "https://gw.example.com" },
      }),
      urlOnly.fetchImpl,
      host.resolve,
    )(state, signal);
    expect(urlOnly.calls).toEqual([
      {
        url: "https://gw.example.com/v1/systemone",
        authorization: `Bearer ${HOST_KEY}`,
      },
    ]);
    expect(host.calls).toHaveLength(2);
  });
});
