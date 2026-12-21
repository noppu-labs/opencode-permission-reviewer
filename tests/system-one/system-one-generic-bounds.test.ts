import { afterEach, describe, expect, test } from "bun:test";
import type { ReviewerConfig } from "../../src/kernel/reviewer-config.ts";
import { resolveConfig } from "../../src/modules/config/services/config.ts";
import { genericEndpoint } from "../../src/modules/reviewer/services/system-one-endpoint.ts";
import { createSystemOneInvoker } from "../../src/modules/reviewer/services/system-one-invoker.ts";
import { SK_CREDENTIAL_LONG } from "../fixtures/synthetic-secrets.ts";
import { JEV_MODEL, systemOneResponse } from "./system-one-fixtures.ts";

const HOST_KEY_VALUE: string = SK_CREDENTIAL_LONG;
const generic: { providerID: string; modelIDs: string[] } = {
  providerID: "omniroute",
  modelIDs: ["decision-1"],
};

describe("a System One host lookup and request are bounded by the reviewer timeout", () => {
  const HOST_KEY = SK_CREDENTIAL_LONG;
  const BUILTIN = "OPENCODE_API_KEY";
  const saved = process.env[BUILTIN];
  afterEach(() => {
    if (saved === undefined) delete process.env[BUILTIN];
    else process.env[BUILTIN] = saved;
  });
  const state = {
    trustedPolicy: { reviewer: "policy", tenant: "tenant" },
    untrustedEvidence: "evidence",
  };
  const quick = (model: string, provider?: typeof generic): ReviewerConfig => ({
    ...resolveConfig({
      model,
      ...(provider ? { systemOneProvider: provider } : {}),
    }),
    timeoutMs: 50,
  });
  /** A fetch that never answers and, like the real one, rejects with the
   *  signal's reason when it aborts. */
  const hang = (_url: string, init?: RequestInit): Promise<Response> =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(init.signal?.reason),
      );
    });
  const failureOf = async (
    run: () => Promise<unknown>,
  ): Promise<{ text: string; ms: number }> => {
    const started = performance.now();
    try {
      await run();
    } catch (error) {
      return {
        text: error instanceof Error ? error.message : String(error),
        ms: performance.now() - started,
      };
    }
    throw new Error("expected a failure");
  };

  test("a lookup that never settles and ignores its signal fails as timed out, and no request is made", async () => {
    let requests = 0;
    const invoke = createSystemOneInvoker(
      quick("omniroute/decision-1", generic),
      async () => {
        requests++;
        return systemOneResponse("decision-1");
      },
      () => new Promise<never>(() => {}),
    );
    const { text, ms } = await failureOf(() =>
      invoke(state, new AbortController().signal),
    );
    expect(text).toContain("timed out");
    expect(text).toContain("50 ms");
    expect(ms).toBeLessThan(500);
    expect(requests).toBe(0);
  });

  test("a lookup that fails keeps its own error", async () => {
    const invoke = createSystemOneInvoker(
      quick("omniroute/decision-1", generic),
      async () => systemOneResponse("decision-1"),
      async () => {
        throw new Error("reviewer isolation unavailable");
      },
    );
    const { text } = await failureOf(() =>
      invoke(state, new AbortController().signal),
    );
    expect(text).toBe("reviewer isolation unavailable");
  });

  test("a generic request that never answers fails as timed out, not as an abort, without the key", async () => {
    const invoke = createSystemOneInvoker(
      quick("omniroute/decision-1", generic),
      hang,
      async () => ({ apiKey: HOST_KEY, baseURL: "https://gw.example.com/v1" }),
    );
    const { text } = await failureOf(() =>
      invoke(state, new AbortController().signal),
    );
    expect(text).toContain("timed out after 50 ms");
    expect(text.toLowerCase()).not.toContain("abort");
    expect(text).not.toContain(HOST_KEY);
  });

  test("a built-in request that never answers fails as timed out, not as an abort", async () => {
    process.env[BUILTIN] = HOST_KEY;
    const invoke = createSystemOneInvoker(quick(JEV_MODEL), hang);
    const { text } = await failureOf(() =>
      invoke(state, new AbortController().signal),
    );
    expect(text).toContain("timed out after 50 ms");
    expect(text.toLowerCase()).not.toContain("abort");
    expect(text).not.toContain(HOST_KEY);
  });

  test("a cancelled review is still reported as cancelled", async () => {
    process.env[BUILTIN] = HOST_KEY;
    const controller = new AbortController();
    const invoke = createSystemOneInvoker(
      { ...resolveConfig({ model: JEV_MODEL }), timeoutMs: 5000 },
      hang,
    );
    const pending = failureOf(() => invoke(state, controller.signal));
    setTimeout(() => controller.abort(new Error("Review cancelled")), 20);
    const { text } = await pending;
    expect(text).not.toContain("timed out");
  });
});

describe("generic System One host settings", () => {
  const VAR = "OPENCODE_API_KEY";
  const saved = process.env[VAR];
  afterEach(() => {
    if (saved === undefined) delete process.env[VAR];
    else process.env[VAR] = saved;
  });

  test("a provider whose key lives only in the credential store gets an actionable reason", () => {
    const run = (): string => {
      try {
        genericEndpoint({
          generic: { providerID: "omniroute" },
          host: { baseURL: "https://gw.example.com/v1" },
          label: "omniroute/decision-1",
          hostLookup: true,
        });
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      return "";
    };
    const text = run();
    expect(text).toContain('systemOneProvider "omniroute"');
    expect(text).toContain("has no API key the reviewer can read");
    expect(text).toContain("set systemOneProvider.apiKeyEnv");
    expect(text).toContain("/connect");
    expect(text).toContain("may not be visible");
  });

  test("without a host lookup the plain missing-key text is kept", () => {
    expect(() =>
      genericEndpoint({
        generic: { providerID: "o", baseURL: "https://gw.example.com" },
        label: "o/m",
      }),
    ).toThrow(/Missing credentials for o\/m: set systemOneProvider\.apiKeyEnv/);
  });

  test("a host {env:NAME} key that names a built-in provider's key variable reads that variable", () => {
    process.env[VAR] = HOST_KEY_VALUE;
    expect(
      genericEndpoint({
        generic: { providerID: "o" },
        host: {
          apiKey: `{env:${VAR}}`,
          baseURL: "https://gw.example.com/v1",
        },
        label: "o/m",
        hostLookup: true,
      }).apiKey,
    ).toBe(HOST_KEY_VALUE);
  });
});
